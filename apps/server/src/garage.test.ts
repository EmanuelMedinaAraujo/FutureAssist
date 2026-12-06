import type { Detection, SimulationOutput } from "@night-companion/shared";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createGarage, FLASH_MS } from "./garage.js";
import { createVoiceActions } from "./voice-actions.js";

afterEach(() => vi.useRealTimers());
describe("server-owned garage bus", () => {
  function setup() {
    const output: SimulationOutput[] = [];
    const garage = createGarage((message) => output.push(message));
    const observe = (
      distance: number,
      approaching: boolean,
      receding = false,
    ) => {
      const detection: Detection = {
        trackId: "01",
        camera: "rear",
        distance,
        distance_m: Math.round(distance),
        direction: "behind_left",
        approaching,
        receding,
      };
      garage.handle({
        type: "perception.frame",
        landmarkDistance: 20,
        detections: [detection, { ...detection, camera: "left" }],
      });
    };
    return {
      output,
      garage,
      observe,
      announcements: () => output.filter((e) => e.type === "scene.announce"),
    };
  }
  it("counts unique tracks, issues each threshold once using unrounded distance, and announces a confirmed departure once", () => {
    const { observe, announcements, output } = setup();
    observe(20.1, true);
    observe(20, true);
    observe(19, true);
    observe(8, true);
    observe(7.99, true);
    observe(8.5, false, true);
    observe(9, false, true);
    observe(7, true);
    expect(announcements().map((m) => [m.event.type, m.urgency])).toEqual([
      ["approach", "medium"],
      ["approach", "high"],
      ["person_moved_away", "low"],
    ]);
    expect(announcements()[0]?.event).toEqual({
      type: "approach",
      direction: "behind_left",
      distance_m: 20,
      behaviour: "walking your way",
      landmark: "elevator",
      landmark_distance_m: 20,
    });
    expect(output.filter((x) => x.type === "scene.context")).toHaveLength(1);
    expect(
      output.filter((x) => x.type === "vehicle.signals")[0]?.signals
        .exteriorPersonCount,
    ).toBe(1);
  });
  it("skips a lower urgency after an initially close detection and does not infer a turn from lost coverage", () => {
    const { observe, garage, announcements } = setup();
    observe(6, true);
    garage.handle({
      type: "perception.frame",
      landmarkDistance: 19,
      detections: [],
    });
    observe(13, true);
    expect(announcements().map((a) => a.urgency)).toEqual(["high"]);
  });
  it("applies a confirmed microphone deterrent to the same vehicle bus as the demo controls", () => {
    const { garage, output } = setup();
    let commandId = "";
    const actions = createVoiceActions((message) => {
      if (message.type === "vehicle.command") commandId = message.id;
    }, garage.apply);
    actions.handle({
      type: "voice.transcript",
      role: "user",
      source: "microphone",
      final: true,
      turnId: "1",
      text: "I really want some cookies",
    });
    expect(commandId).not.toBe("");
    expect(output).toHaveLength(0);
    actions.handle({ type: "vehicle.result", id: commandId, status: "done" });
    actions.handle({ type: "vehicle.result", id: commandId, status: "done" });
    expect(output).toHaveLength(1);
    expect(output[0]).toMatchObject({
      type: "vehicle.signals",
      signals: { horn: true, flashing: true },
    });
    actions.clear();
    garage.dispose();
  });
  it("clears momentary actions on a timer and keeps persistent actions until reset", () => {
    vi.useFakeTimers();
    const { garage, output } = setup();
    garage.apply(["lock", "headlights_on", "flash_lights", "honk"]);
    const state = () =>
      output.filter((m) => m.type === "vehicle.signals").at(-1)?.signals;
    expect(state()).toMatchObject({
      horn: true,
      flashing: true,
      locked: true,
      headlights: true,
    });
    vi.advanceTimersByTime(700);
    expect(state()).toMatchObject({ horn: false, flashing: true });
    vi.advanceTimersByTime(FLASH_MS - 800);
    expect(state()).toMatchObject({ flashing: true });
    vi.advanceTimersByTime(200);
    expect(state()).toMatchObject({
      flashing: false,
      locked: true,
      headlights: true,
    });
    garage.apply(["headlights_off"]);
    expect(state()).toMatchObject({ headlights: false, locked: true });
    garage.handle({ type: "simulation.reset" });
    expect(state()?.locked).toBe(false);
  });
});
