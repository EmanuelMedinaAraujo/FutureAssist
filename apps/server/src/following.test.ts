import type { FollowingFrame, SimulationOutput } from "@night-companion/shared";
import { describe, expect, it } from "vitest";
import { createFollowing } from "./following.js";

function drive() {
  const events: SimulationOutput[] = [];
  const following = createFollowing((event) => events.push(event));
  function sample(seconds: number, patch: Partial<FollowingFrame> = {}) {
    following.observe({
      type: "following.frame",
      seconds,
      turns: Math.min(3, Math.floor(seconds / 4)),
      detourTurns: 0,
      canReroute: true,
      lane: seconds >= 3 ? 1 : 0,
      rear: { trackId: "grey", gap: 20, lane: seconds >= 5 ? 1 : 0 },
      ...patch,
    });
  }
  return { events, following, sample };
}

describe("following vehicle", () => {
  it("announces at the third shared turn, reroutes on consent and escalates once", () => {
    const { events, following, sample } = drive();
    for (let second = 0; second < 12; second++) sample(second);
    expect(events).toEqual([]);

    sample(12);
    sample(13);
    expect(events).toEqual([
      {
        type: "scene.announce",
        event: {
          type: "following_vehicle",
          turns: 3,
          gap_m: 20,
          action: "lit_detour",
        },
        urgency: "medium",
        trackId: "grey",
      },
    ]);
    following.transcript("Don't take the detour");
    expect(events).toHaveLength(1);
    following.transcript("Take the detour, please.");
    sample(14);
    sample(15, { turns: 4, detourTurns: 1, canReroute: false });
    sample(16, { turns: 4, detourTurns: 1, canReroute: false });
    sample(17, { turns: 4, detourTurns: 1, canReroute: false, rear: null });
    expect(events.slice(1)).toEqual([
      { type: "following.detour" },
      {
        type: "scene.context",
        context: { navigation: "staffed_petrol_station" },
      },
      {
        type: "scene.announce",
        event: {
          type: "following_vehicle",
          turns: 4,
          gap_m: 20,
          action: "offer_help",
        },
        urgency: "high",
        trackId: "grey",
      },
    ]);
    sample(18, { turns: 4, detourTurns: 1, rear: null, departedTrack: "grey" });
    sample(19, { turns: 4, detourTurns: 1, rear: null, departedTrack: "grey" });
    expect(events.at(-1)).toEqual({
      type: "scene.announce",
      event: { type: "following_vehicle_departed" },
      urgency: "low",
      trackId: "grey",
    });
    expect(events).toHaveLength(5);
  });

  it("can detect a steady mirrored track after two minutes without three turns", () => {
    const { events, sample } = drive();
    for (let second = 0; second < 120; second++) sample(second, { turns: 1 });
    expect(events).toEqual([]);
    sample(120, { turns: 1 });
    expect(events).toHaveLength(1);
  });

  it.each([
    "matched lane at start",
    "no mirror",
    "varying gap",
    "changed track",
    "main road",
    "sample gap",
  ])("suppresses a warning with %s", (scenario) => {
    const { events, sample } = drive();
    for (let second = 0; second < 20; second++) {
      if (scenario === "sample gap" && [9, 10, 11].includes(second)) continue;
      sample(second, {
        turns: scenario === "main road" ? 1 : Math.floor(second / 4),
        rear: {
          trackId:
            scenario === "changed track" && second >= 10 ? "blue" : "grey",
          gap: scenario === "varying gap" && second % 2 === 0 ? 32 : 20,
          lane: Number(
            scenario === "matched lane at start" ||
              (scenario !== "no mirror" && second >= 5),
          ),
        },
      });
    }
    expect(events).toEqual([]);
  });

  it("clears the pending offer on reset and rejects a late detour", () => {
    const { events, following, sample } = drive();
    for (let second = 0; second <= 13; second++) sample(second);
    sample(14, { canReroute: false });
    following.acceptDetour();
    following.reset();
    following.acceptDetour();
    expect(events).toHaveLength(1);
  });
});
