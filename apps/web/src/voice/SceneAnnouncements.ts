import {
  type AnnounceEvent,
  formatAnnouncement,
  type Urgency,
} from "@night-companion/shared";

const MEDIUM_WAIT_MS = 2200;
const LOW_WAIT_MS = 5000;
const SAFETY_MAX_AGE_MS = 10_000;

type PendingAnnouncement = {
  text: string;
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

  constructor(
    private readonly send: (text: string, interrupt: boolean) => void,
    private readonly canSend: () => boolean,
  ) {}

  async add(event: AnnounceEvent, urgency: Urgency, trackId?: string) {
    // Keep the track ID out of the spoken prompt. Older callers without an
    // ID use one shared track for approach and departure.
    const track =
      event.type === "approach" ||
      event.type === "person_moved_away" ||
      event.type === "following_vehicle" ||
      event.type === "following_vehicle_departed"
        ? (trackId ?? null)
        : undefined;
    const now = Date.now();
    let dispatchAt =
      now + (urgency === "medium" ? MEDIUM_WAIT_MS : LOW_WAIT_MS);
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
      if (track !== undefined && event.type === "approach")
        this.warnedHigh.add(track);
      return;
    }
    return new Promise<void>((resolve, reject) => {
      const item: PendingAnnouncement = {
        text,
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
      // A handover acknowledgment can wait for a break in conversation.
      if (event.type !== "handover_to_phone") {
        item.timer = setTimeout(
          () => this.dispatch(item, true),
          Math.max(0, dispatchAt - now),
        );
      }
      this.pending.add(item);
      this.flush();
    });
  }

  flush() {
    if (!this.canSend()) return false;
    for (const item of this.pending) {
      if (item.urgency === "medium" && this.dispatch(item, false)) return true;
    }
    for (const item of this.pending) {
      if (this.dispatch(item, false)) return true;
    }
    return false;
  }

  clear() {
    for (const item of this.pending) {
      this.remove(item);
      item.reject(new Error("The call ended before the announcement."));
    }
    this.warnedHigh.clear();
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
      item.resolve();
      return true;
    } catch (error) {
      item.reject(error);
      return false;
    }
  }
}
