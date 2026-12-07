import { describe, expect, it } from "vitest";
import { agentConfig, dynamicVariableNames } from "./agent-config.js";
import { formatActionResult } from "./vehicle.js";
import {
  formatAnnouncement,
  formatContext,
  formatCovertAction,
  formatSession,
  requestedCamera,
} from "./voice.js";

describe("injected events", () => {
  it.each([
    ["Mara, show me the cameras. Who's out there?", "auto"],
    ["Could you show all the cameras?", "all"],
    ["What does the back camera see?", "rear"],
    ["Can you see someone?", "auto"],
    ["Is she gone now?", "auto"],
    ["Don't show the cameras.", undefined],
    ["She told me to show the cameras.", undefined],
  ])("recognizes direct camera requests in %s", (text, expected) => {
    expect(requestedCamera(text)).toBe(expected);
  });

  it("formats exact protocol lines, including rounded distances and nulls", () => {
    expect(
      formatContext({
        session_state: "GUARD_MODE",
        lighting: "dark",
        person_count: 0,
      }),
    ).toBe(
      '[CONTEXT] {"session_state":"GUARD_MODE","lighting":"dark","person_count":0}',
    );
    expect(
      formatAnnouncement(
        {
          type: "approach",
          direction: "behind_left",
          distance_m: 15.2,
          behaviour: "walking your way",
          landmark: "elevator",
          landmark_distance_m: 20,
        },
        "medium",
      ),
    ).toBe(
      '[ANNOUNCE urgency=medium] {"type":"approach","direction":"behind_left","distance_m":15,"behaviour":"walking your way","landmark":"elevator","landmark_distance_m":20}',
    );
    expect(
      formatAnnouncement(
        {
          type: "approach",
          direction: null,
          distance_m: null,
          behaviour: "crossing",
        },
        "high",
      ),
    ).toBe(
      '[ANNOUNCE urgency=high] {"type":"approach","direction":null,"distance_m":null,"behaviour":"crossing"}',
    );
    expect(formatAnnouncement({ type: "arrival_offer" }, "low")).toBe(
      '[ANNOUNCE urgency=low] {"type":"arrival_offer"}',
    );
    expect(formatCovertAction({ type: "deterrent_triggered" })).toBe(
      "[COVERT_ACTION deterrent_triggered]",
    );
    expect(
      formatCovertAction({
        type: "contacts_alerted",
        name: "Anna",
        status: "acknowledged",
      }),
    ).toBe("[COVERT_ACTION contacts_alerted name=Anna status=acknowledged]");
    expect(() =>
      formatCovertAction({
        type: "contacts_alerted",
        name: "Anna\nMom",
        status: "acknowledged",
      }),
    ).toThrow();
    expect(formatSession("handover_to_phone", "ready")).toBe(
      "[SESSION handover_to_phone] exit_status=ready",
    );
    expect(formatSession("reconnected")).toBe("[SESSION reconnected]");
    expect(formatActionResult("flash_lights", "done")).toBe(
      "[ACTION_RESULT action=flash_lights status=done]",
    );
    expect(formatActionResult("headlights_on", "denied")).toBe(
      "[ACTION_RESULT action=headlights_on status=denied]",
    );
  });

  it("keeps the hard rules in the condensed Mara prompt", () => {
    const { systemPrompt, firstMessage, tools } = agentConfig;
    expect(firstMessage).toBe("");
    expect(systemPrompt.trim().split(/\s+/).length).toBeLessThanOrEqual(650);
    for (const phrase of [
      "danger",
      "threat",
      "run",
      "suspicious",
      "creep",
      "being followed",
      "you’re safe",
      "don’t panic",
      "coming for you",
      "probably heading to their car",
      "I was able to contact",
      "112",
      "one one two",
      "silence_check_in",
      "safe_arrival",
      "user_request",
    ])
      expect(systemPrompt).toContain(phrase);
    for (const name of dynamicVariableNames)
      expect(systemPrompt).toContain(`{{${name}}}`);
    expect(tools.map(({ name }) => name)).toEqual([
      "vehicle_action",
      "end_companion_call",
      "show_camera",
      "get_surroundings",
      "contact_friend",
    ]);
  });
});
