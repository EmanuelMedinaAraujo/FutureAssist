import { afterEach, describe, expect, it, vi } from "vitest";
import { SceneAnnouncements } from "./SceneAnnouncements";

afterEach(() => {
  vi.useRealTimers();
});

describe("scene announcements", () => {
  it("lets a check-in wait for the turn-away correction instead of cutting it off", async () => {
    vi.useFakeTimers();
    const sent: { text: string; interrupt: boolean }[] = [];
    let speaking = false;
    const queue = new SceneAnnouncements(
      (text, interrupt) => {
        sent.push({ text, interrupt });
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
    expect(sent.map(({ text }) => text)).toEqual([
      expect.stringContaining('"approach"'),
      expect.stringContaining('"person_moved_away"'),
    ]);
    expect(sent[1]?.interrupt).toBe(true);
    vi.advanceTimersByTime(10_000);
    expect(sent).toHaveLength(2);
    // Only at the next pause does she ask.
    speaking = false;
    expect(queue.flush()).toBe(true);
    expect(sent[2]).toEqual({
      text: expect.stringContaining('"silence_check_in"'),
      interrupt: false,
    });
  });
});
