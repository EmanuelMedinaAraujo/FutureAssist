import { afterEach, describe, expect, it, vi } from "vitest";
import {
  SceneAnnouncements,
  setTrackLookup,
  type TrackNow,
} from "./SceneAnnouncements";

afterEach(() => {
  vi.useRealTimers();
});

describe("scene announcements", () => {
  it("lets a check-in wait for the turn-away correction instead of cutting it off", async () => {
    vi.useFakeTimers();
    const sent: string[] = [];
    let speaking = false;
    const queue = new SceneAnnouncements(
      (text) => {
        sent.push(text);
        speaking = true;
      },
      () => !speaking,
    );
    void queue.add(
      {
        type: "approach",
        direction: "behind",
        distance_m: 7,
        behaviour: "coming towards you",
      },
      "high",
      "P01",
    );
    void queue.add(
      { type: "person_moved_away", behaviour: "moving away from you" },
      "low",
      "P01",
    );
    void queue.add({ type: "silence_check_in", attempt: 1 }, "low");
    // Mara is still warning when the check-in's wait runs out: it holds.
    vi.advanceTimersByTime(2600);
    expect(sent).toEqual([expect.stringContaining('"approach"')]);
    speaking = false;
    queue.flush();
    expect(sent[1]).toContain('"person_moved_away"');
    vi.advanceTimersByTime(6000);
    expect(sent).toHaveLength(2);
    speaking = false;
    queue.flush();
    expect(sent[2]).toContain('"silence_check_in"');
  });

  it("says where the person is when the warning goes out, not when it was queued", () => {
    vi.useFakeTimers();
    const sent: string[] = [];
    const queue = new SceneAnnouncements(
      (text) => sent.push(text),
      () => false,
      () => true,
    );
    let now: TrackNow = { direction: "behind", distance_m: 14 };
    const stop = setTrackLookup((track) => (track === "P01" ? now : undefined));
    try {
      void queue.add(
        {
          type: "approach",
          direction: "behind",
          distance_m: 15,
          behaviour: "walking your way",
        },
        "medium",
        "P01",
      );
      // She turns half-way round while the warning waits.
      now = { direction: "behind_right", distance_m: 12 };
      vi.advanceTimersByTime(2500);
      expect(sent).toHaveLength(1);
      expect(sent[0]).toMatch(/"direction":"behind_right"/);
      expect(sent[0]).toMatch(/"distance_m":12/);
    } finally {
      stop();
    }
  });
});
