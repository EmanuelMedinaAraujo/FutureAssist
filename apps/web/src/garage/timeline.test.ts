import type { ServerMessage } from "@night-companion/shared";
import { describe, expect, it } from "vitest";
import { createCompanionSession } from "../../../server/src/companion-session";
import { createGarage } from "../../../server/src/garage";
import { GaragePlayer, scenarios } from "./player";
import { parseScenario } from "./timeline";

describe("scenario timelines", () => {
  const example = scenarios[0];
  it("parses all five scripts and rejects bad paths, actions, duplicate tracks or out-of-range cues", () => {
    expect(scenarios.map((s) => s.id)).toEqual(["S1", "S2", "S3", "S5", "S6"]);
    for (const patch of [
      { lena: [] },
      {
        lena: [
          [1, 0, 0],
          [0, 0, 1],
        ],
      },
      { car: [[90, 1, 1]] },
      { cues: [{ at: 0, type: "voice.transcript" }] },
      { cues: [{ type: "vehicle.set", at: 0, patch: { gear: "N" } }] },
      { cues: [{ at: 90, type: "simulation.drop" }] },
      {
        people: [
          { id: "A", path: [[0, 1, 1]] },
          { id: "A", path: [[0, 2, 2]] },
        ],
      },
    ])
      expect(() => parseScenario({ ...example, ...patch })).toThrow();
  });
  function run(id: string, speed: number) {
    const messages: ServerMessage[] = [];
    const send = (message: ServerMessage) => {
      messages.push(message);
      if (message.type === "session.state") player.sessionState = message.state;
      if (message.type === "vehicle.signals") player.receive(message);
    };
    const companion = createCompanionSession({
      send,
      onTransition: () => garage.publishContext(),
      safety: {
        sessionStarted() {},
        sessionEnded() {},
        connectionLost() {},
        reconnected() {},
        silenceUnanswered() {},
        alertFriends() {},
        locationUpdate() {},
      },
    });
    companion.socket(true);
    companion.voice({ type: "voice.state", state: "listening" });
    const garage = createGarage(send, {
      state: () => companion.snapshot().state,
      observe: companion.observe,
    });
    const player = new GaragePlayer((m) => {
      garage.handle(m);
      if (m.type === "simulation.reset") companion.reset();
      return true;
    });
    player.reset(id, "scenario");
    player.speed = speed;
    player.toggle();
    let waited = false;
    for (let i = 0; i < 60 * 31 && player.playing; i++) {
      if (player.waitingForCompanion) {
        waited = true;
        companion.respond(true);
      }
      player.tick(1 / 60);
    }
    return {
      messages,
      player,
      garage,
      waited,
      events: messages.filter((m) => m.type === "scene.announce"),
    };
  }
  for (const speed of [1, 4]) {
    it(`plays behind-left approach, escalation, departure and elevator arrival at ${speed}×`, () => {
      const { events, waited } = run("S2", speed);
      expect(waited).toBe(true);
      expect(events.map((e) => [e.event.type, e.urgency])).toEqual([
        ["arrival_offer", "low"],
        ["approach", "medium"],
        ["approach", "high"],
        ["person_moved_away", "low"],
        ["landmark_reached", "low"],
      ]);
      expect(events[1]?.event).toMatchObject({ direction: "behind_left" });
    });
  }
  it("orders the arrival context before the offer, drops only S5, and leaves S3 waiting for a real or demo command", () => {
    const s1 = run("S1", 4);
    expect(s1.events[0]?.event.type).toBe("arrival_offer");
    expect(
      s1.messages[
        s1.messages.findIndex((m) => m.type === "scene.announce") - 1
      ],
    ).toMatchObject({
      type: "scene.context",
      context: {
        session_state: "OFFERED",
        person_count: 0,
        lighting: "dark",
      },
    });
    expect(
      run("S5", 4).messages.filter((m) => m.type === "session.drop"),
    ).toHaveLength(1);
    expect(
      run("S3", 4)
        .messages.filter((m) => m.type === "vehicle.signals")
        .some((m) => m.signals.horn),
    ).toBe(false);
    expect(run("S6", 4).events.map((m) => m.event.type)).toEqual([
      "arrival_offer",
      "landmark_reached",
    ]);
  });
  it("holds the clock when paused and resets paths and transient tracks on restart", () => {
    const { player } = run("S2", 4);
    player.toggle();
    player.tick(0.1);
    player.toggle();
    const t = player.time;
    player.tick(0.1);
    expect(player.time).toBe(t);
    player.spawn("right", 1);
    expect(player.world.people.length).toBe(1);
    player.reset();
    expect(player.world.people.length).toBe(0);
    expect(player.time).toBe(0);
  });
});
