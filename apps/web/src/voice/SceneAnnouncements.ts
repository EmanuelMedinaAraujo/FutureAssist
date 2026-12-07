import {
  type AnnounceEvent,
  type Direction,
  formatAnnouncement,
  type Urgency,
} from "@night-companion/shared";

/** Where a tracked person is now, relative to Lena. */
export type TrackNow = {
  direction: Direction;
  distance_m: number;
  approaching?: boolean;
};
let lookup: ((track: string) => TrackNow | undefined) | undefined;

/**
 * The game registers where each tracked person is now. A warning waits a
 * moment before Mara hears it, and Lena may turn meanwhile: the direction
 * and distance are filled in when it is sent, not when it was queued.
 */
export function setTrackLookup(next: (track: string) => TrackNow | undefined) {
  lookup = next;
  return () => {
    if (lookup === next) lookup = undefined;
  };
}

function current(event: AnnounceEvent, track?: string | null) {
  const now = track ? lookup?.(track) : undefined;
  if (
    event.type === "approach" &&
    track &&
    lookup &&
    (!now?.direction.startsWith("behind") ||
      now.approaching === false ||
      now.distance_m > 8)
  )
    return;
  if (!now) return event;
  if (event.type === "approach")
    return { ...event, direction: now.direction, distance_m: now.distance_m };
  if (event.type === "person_moved_away")
    return { ...event, direction: now.direction };
  return event;
}

const LOW_WAIT_MS = 5000;
/**
 * A warning waits this long for her to stop talking. After that it goes as
 * soon as Mara is quiet, so a noisy garage cannot hold it back.
 */
const MEDIUM_WAIT_MS = 2200;
/** How often a due warning checks whether Mara has finished speaking. */
const RETRY_MS = 200;
/** A turn-away must hold for a moment before Mara corrects herself. */
const MOVED_AWAY_WAIT_MS = 600;
/**
 * The correction never overtakes its warning: Gemini starts speaking about
 * 1.3 s after a prompt, and the warning must have been heard first.
 */
const WARNING_HEARD_MS = 2500;
const SAFETY_MAX_AGE_MS = 10_000;

type PendingAnnouncement = {
  event: AnnounceEvent;
  type: AnnounceEvent["type"];
  track?: string | null;
  urgency: Urgency;
  dispatchAt: number;
  expiresAt: number;
  timer?: ReturnType<typeof setTimeout>;
  resolve: () => void;
  reject: (error: unknown) => void;
};

export class SceneAnnouncements {
  private pending = new Set<PendingAnnouncement>();
  private warnedHigh = new Set<string | null>();
  /** Tracks Mara has already warned about, and when the warning went out. */
  private warned = new Map<string | null, number>();

  constructor(
    private readonly send: (text: string) => void,
    /** Nobody is talking: anything may be said now. */
    private readonly canSend: () => boolean,
    /** Mara is not speaking, though the microphone may still hear noise. */
    private readonly maraQuiet: () => boolean = canSend,
  ) {}

  /**
   * Queues something for Mara to say. Nothing cuts her off: news about a
   * person goes first once she has finished her sentence, ahead of anything
   * else, and the latest position replaces an older one still waiting.
   */
  async add(event: AnnounceEvent, urgency: Urgency, trackId?: string) {
    // Keep the track ID out of the spoken prompt. Older callers without an
    // ID use one shared track for approach and departure.
    const track =
      event.type === "approach" || event.type === "person_moved_away"
        ? (trackId ?? null)
        : undefined;
    const now = Date.now();
    let dispatchAt =
      track === undefined
        ? now + LOW_WAIT_MS
        : urgency === "high"
          ? now
          : now + MEDIUM_WAIT_MS;
    if (event.type === "person_moved_away") {
      // Nobody was warned about them: the turn alone is not news.
      const warnedAt = this.warned.get(track ?? null);
      if (warnedAt === undefined) {
        if (
          ![...this.pending].some(
            (item) => item.track === track && item.type === "approach",
          )
        )
          return;
        // The person turned before the queued warning could be spoken.
        event = { ...event, firstNotice: true };
        dispatchAt = now;
      } else {
        dispatchAt = Math.max(
          now + MOVED_AWAY_WAIT_MS,
          warnedAt + WARNING_HEARD_MS,
        );
      }
    }
    if (track !== undefined) {
      if (
        event.type === "approach" &&
        urgency !== "high" &&
        this.warnedHigh.has(track)
      )
        return;
      for (const previous of this.pending) {
        if (previous.track !== track) continue;
        if (previous.urgency === urgency && previous.type === event.type)
          dispatchAt = Math.min(dispatchAt, previous.dispatchAt);
        if (
          previous.urgency === "high" &&
          event.type === "approach" &&
          urgency !== "high"
        )
          return;
        this.remove(previous);
        previous.resolve();
      }
    }

    return new Promise<void>((resolve, reject) => {
      const item: PendingAnnouncement = {
        event,
        type: event.type,
        track,
        urgency,
        resolve,
        reject,
        dispatchAt,
        expiresAt:
          track === undefined && event.type !== "handover_to_phone"
            ? Infinity
            : now + SAFETY_MAX_AGE_MS,
      };
      this.pending.add(item);
      this.flush();
      if (this.pending.has(item) && event.type !== "handover_to_phone")
        this.retry(item, dispatchAt - now);
    });
  }

  flush() {
    const open = this.canSend();
    if (!open && !this.maraQuiet()) return false;
    const now = Date.now();
    // A turn-away waits until its warning has been heard, and anything
    // that is not about a person waits behind it.
    const correcting = [...this.pending].some(
      (item) => item.type === "person_moved_away",
    );
    const ready = [...this.pending].filter((item) =>
      !open
        ? item.track !== undefined && now >= item.dispatchAt
        : item.type === "person_moved_away"
          ? now >= item.dispatchAt
          : item.track !== undefined || !correcting,
    );
    // The turn-away first, then the closest warning, then everything else.
    const rank = (item: PendingAnnouncement) =>
      item.track === undefined
        ? 3
        : item.type === "person_moved_away"
          ? 0
          : item.urgency === "high"
            ? 1
            : 2;
    for (const item of ready.sort((a, b) => rank(a) - rank(b)))
      if (this.pending.has(item) && this.dispatch(item)) return true;
    return false;
  }

  clear() {
    for (const item of this.pending) {
      this.remove(item);
      item.reject(new Error("The call ended before the announcement."));
    }
    this.warnedHigh.clear();
    this.warned.clear();
  }

  /** Checks again until the item has been said or has expired. */
  private retry(item: PendingAnnouncement, wait: number) {
    item.timer = setTimeout(
      () => {
        if (!this.pending.has(item)) return;
        if (Date.now() >= item.expiresAt) {
          this.remove(item);
          item.resolve();
          return;
        }
        this.flush();
        if (this.pending.has(item))
          this.retry(item, item.track === undefined ? LOW_WAIT_MS : RETRY_MS);
      },
      Math.max(0, wait),
    );
  }

  private remove(item: PendingAnnouncement) {
    clearTimeout(item.timer);
    this.pending.delete(item);
  }

  private dispatch(item: PendingAnnouncement) {
    this.remove(item);
    if (Date.now() >= item.expiresAt) {
      item.resolve();
      return false;
    }
    try {
      const event = current(item.event, item.track);
      if (!event) {
        item.resolve();
        return false;
      }
      this.send(formatAnnouncement(event, item.urgency));
      if (item.type === "approach") {
        this.warned.set(item.track ?? null, Date.now());
        if (item.urgency === "high") this.warnedHigh.add(item.track ?? null);
      }
      item.resolve();
      return true;
    } catch (error) {
      item.reject(error);
      return false;
    }
  }
}
