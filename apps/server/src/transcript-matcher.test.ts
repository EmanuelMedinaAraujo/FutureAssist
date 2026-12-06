import { describe, expect, it } from "vitest";
import {
  createTranscriptMatcher,
  normalizeTranscript,
  transcriptRules,
} from "./transcript-matcher.js";

const match = createTranscriptMatcher();

describe("transcript matching", () => {
  it("normalizes punctuation, spacing and contractions", () => {
    expect(normalizeTranscript("  I’D  love\ta CUP of tea! ")).toBe(
      "i would love a cup of tea",
    );
    expect(normalizeTranscript("Don't honk; I can't hear.")).toBe(
      "do not honk i can not hear",
    );
  });

  it.each([
    ["I really want some cookies.", "cookies"],
    ["I'd really want cookies.", "cookies"],
    ["I really want some cookie!", "cookies"],
    ["I really want cookies", "cookies"],
    ["I’d love a cup of tea.", "tea"],
    ["I would love a cup of tea", "tea"],
    ["Mara, please flash my lights.", "flash-lights"],
    ["Um, could you blink the lights for me?", "flash-lights"],
    ["Could you flash my light, please?", "flash-lights"],
    ["Can you honk?", "honk"],
    ["Can you honk the horn?", "honk"],
    ["Hey Mara, please sound the horn.", "honk"],
    ["Turn the headlights on.", "headlights-on"],
    ["Would you switch on the headlights?", "headlights-on"],
    ["Turn on the lights, please.", "headlights-on"],
    ["Lights on.", "headlights-on"],
    ["Turn the headlights off.", "headlights-off"],
    ["Mara, could you turn off the lights?", "headlights-off"],
    ["Lights off", "headlights-off"],
    ["Could you lock my car, thanks?", "lock"],
    ["Lock the doors.", "lock"],
  ])("matches %j as %s", (text, id) => {
    expect(match(text)?.id).toBe(id);
  });

  it.each([
    "I could kill for cookies",
    "cookies are overrated",
    "my lights are fine",
    "I really do not want some cookies",
    "I don't want any cookies",
    "I really want some coffee",
    "Tea sounds pretty good right now",
    "I'd love a cup of coffee",
    "She said I really want some cookies yesterday",
    "The lights flashed just now",
    "Did you flash my lights?",
    "Don't flash my lights",
    "Please don't honk the horn",
    "If you can, honk",
    "Lock my car only if it's raining",
    "Turn off the horn",
    "Flash the lights off",
    "Unlock my car",
    "Lock or unlock the doors?",
    "Honk means sound the horn",
    "",
  ])("ignores %j", (text) => {
    expect(match(text)).toBeUndefined();
  });

  it("honours a stricter threshold from config", () => {
    const strict = createTranscriptMatcher(
      transcriptRules.map((rule) => ({ ...rule, threshold: 1 })),
    );
    expect(strict("I really want some cookie")).toBeUndefined();
    expect(strict("I really want some cookies")?.id).toBe("cookies");
  });
});
