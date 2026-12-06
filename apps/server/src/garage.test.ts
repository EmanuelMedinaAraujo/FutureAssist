import type { Detection, SimulationOutput } from "@night-companion/shared";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  ALARM_BEEPS,
  createGarage,
  FLASH_MS,
  HORN_BEEP_MS,
  HORN_BEEPS,
  HORN_GAP_MS,
} from "./garage.js";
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
      direction: Detection["direction"] = "behind_left",
    ) => {
      const detection: Detection = {
        trackId: "01",
        camera: "rear",
        distance,
        distance_m: Math.round(distance),
        direction,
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
  it("warns only about people behind her, once they are behind", () => {
    const { observe, announcements } = setup();
    observe(15, true, false, "ahead_left");
    observe(6, true, false, "right");
    expect(announcements()).toEqual([]);
    observe(5, true, false, "behind_right");
    expect(announcements().map((m) => [m.event.type, m.urgency])).toEqual([
      ["approach", "high"],
    ]);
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
  it("honks a few times on request", () => {
    vi.useFakeTimers();
    const { garage, output } = setup();
    garage.apply(["honk"]);
    vi.advanceTimersByTime(10_000);
    const horn = output
      .filter((m) => m.type === "vehicle.signals")
      .map((m) => m.signals.horn);
    const blasts = horn.filter((on, i) => on && !horn[i - 1]).length;
    expect(blasts).toBe(HORN_BEEPS);
    expect(horn.at(-1)).toBe(false);
    garage.dispose();
    vi.useRealTimers();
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
    // With the flashing, the horn sounds like an alarm: six blasts.
    const blasts = () =>
      output.filter(
        (m, i, all) =>
          m.type === "vehicle.signals" &&
          m.signals.horn &&
          !all.slice(0, i).findLast((p) => p.type === "vehicle.signals")
            ?.signals.horn,
      ).length;
    vi.advanceTimersByTime(ALARM_BEEPS * (HORN_BEEP_MS + HORN_GAP_MS));
    expect(blasts()).toBe(ALARM_BEEPS);
    expect(state()).toMatchObject({ horn: false, flashing: true });
    vi.advanceTimersByTime(
      FLASH_MS - 100 - ALARM_BEEPS * (HORN_BEEP_MS + HORN_GAP_MS),
    );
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
