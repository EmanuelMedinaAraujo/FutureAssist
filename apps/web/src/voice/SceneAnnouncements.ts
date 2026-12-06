import {
  type AnnounceEvent,
  formatAnnouncement,
  type Urgency,
} from "@night-companion/shared";

const MEDIUM_WAIT_MS = 2200;
const LOW_WAIT_MS = 5000;
/** A turn-away corrects a warning, so it may cut in almost at once... */
const MOVED_AWAY_WAIT_MS = 600;
/**
 * ...but only once the warning is audible: Gemini starts speaking about
 * 1.3 s after a prompt, so this leaves time for its first words.
 */
const WARNING_HEARD_MS = 2500;
const SAFETY_MAX_AGE_MS = 10_000;

type PendingAnnouncement = {
  text: string;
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
    private readonly send: (text: string, interrupt: boolean) => void,
    private readonly canSend: () => boolean,
  ) {}

  async add(event: AnnounceEvent, urgency: Urgency, trackId?: string) {
    // Keep the track ID out of the spoken prompt. Older callers without an
    // ID use one shared track for approach and departure.
    const track =
      event.type === "approach" || event.type === "person_moved_away"
        ? (trackId ?? null)
        : undefined;
    const now = Date.now();
    let dispatchAt =
      now + (urgency === "medium" ? MEDIUM_WAIT_MS : LOW_WAIT_MS);
    if (event.type === "person_moved_away") {
      // Nobody was warned about them: the turn alone is not news.
      const warnedAt = this.warned.get(track ?? null);
      if (warnedAt === undefined) {
        for (const item of this.pending)
          if (item.track === track) {
            this.remove(item);
            item.resolve();
          }
        return;
      }
      dispatchAt = Math.max(
        now + MOVED_AWAY_WAIT_MS,
        warnedAt + WARNING_HEARD_MS,
      );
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
        // A position update should not extend the wait for the warning.
        if (previous.urgency === urgency) dispatchAt = previous.dispatchAt;
        this.remove(previous);
        previous.resolve();
      }
    }

    const text = formatAnnouncement(event, urgency);
    if (urgency === "high") {
      this.send(text, true);
      if (track !== undefined && event.type === "approach") {
        this.warnedHigh.add(track);
        this.warned.set(track, Date.now());
      }
      return;
    }
    return new Promise<void>((resolve, reject) => {
      const item: PendingAnnouncement = {
        text,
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
      // Only news about a person may cut Mara off once its wait is over. A
      // check-in or a landmark waits for a pause, so it never talks over a
      // warning or its correction.
      if (track !== undefined) {
        item.timer = setTimeout(
          () => this.dispatch(item, true),
          Math.max(0, dispatchAt - now),
        );
      } else if (event.type !== "handover_to_phone") {
        item.timer = setTimeout(
          () => this.flush(),
          Math.max(0, dispatchAt - now),
        );
      }
      this.pending.add(item);
      this.flush();
    });
  }

  flush() {
    if (!this.canSend()) return false;
    const now = Date.now();
    // A turn-away waits until its warning has been heard, and anything
    // that is not about a person waits behind it.
    const correcting = [...this.pending].some(
      (item) => item.type === "person_moved_away",
    );
    const ready = [...this.pending].filter((item) =>
      item.type === "person_moved_away"
        ? now >= item.dispatchAt
        : item.track !== undefined || !correcting,
    );
    for (const item of ready) {
      if (
        (item.urgency === "medium" || item.type === "person_moved_away") &&
        this.dispatch(item, false)
      )
        return true;
    }
    for (const item of ready) {
      if (this.pending.has(item) && this.dispatch(item, false)) return true;
    }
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

  private remove(item: PendingAnnouncement) {
    clearTimeout(item.timer);
    this.pending.delete(item);
  }

  private dispatch(item: PendingAnnouncement, interrupt: boolean) {
    this.remove(item);
    if (Date.now() >= item.expiresAt) {
      item.resolve();
      return false;
    }
    try {
      this.send(item.text, interrupt);
      if (item.type === "approach")
        this.warned.set(item.track ?? null, Date.now());
      item.resolve();
      return true;
    } catch (error) {
      item.reject(error);
      return false;
    }
  }
}
