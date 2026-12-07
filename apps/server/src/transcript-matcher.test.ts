import { describe, expect, it } from "vitest";
import {
  createTranscriptMatcher,
  createVoiceMatcher,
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

describe("current wishes", () => {
  const { match } = createVoiceMatcher();

  it.each([
    ["I could really go for some biscuits", "cookies"],
    ["I'm craving cookies right now", "cookies"],
    ["I could kill for cookies right now", "cookies"],
    ["Could murder a cuppa", "tea"],
    ["A cup of tea would be lovely", "tea"],
    ["Tea sounds really good right now", "tea"],
    ["I could do with a brew", "tea"],
    ["I fancy a nice mug of black tea", "tea"],
    ["Not now, but, uh, can you get me a cup of tea please?", "tea"],
    ["Could I please have a cup of tea?", "tea"],
  ])("recognizes %j as a paraphrase for %s", (text, id) => {
    expect(match(text)).toMatchObject([{ rule: { id }, layer: "intent" }]);
  });

  it.each([
    "I don't want cookies",
    "He'd love a cup of tea",
    "I love a cup of tea in the morning",
    "Do you want some cookies?",
    "Mara, would you fancy a cuppa?",
    "Spill the tea",
    "It's not my cup of tea",
    "That's the way the cookie crumbles",
    "I made cookies yesterday",
    "I really baked some cookies",
    "My sister and I had a cookie bake-off",
    "I really want some cookies recipes",
    "I believe he wants some cookies.",
    "I could use a brew, an IPA if you've got one",
    '"I really want some cookies"',
    '"I really want some cookies", Mara.',
    `Because "I'd love a cup of tea."`,
    "Because she said she'd love a cup of tea.",
    "Not now, but please don't get me a cup of tea.",
    "Not now, but would you like a cup of tea?",
    "Could you bring my sister a cup of tea?",
    "Could you make me a cup of tea after I get home?",
    "I don't want cookies, Mara.",
    "I'd really like a slice of cake",
  ])("ignores %j", (text) => {
    expect(match(text)).toEqual([]);
  });

  it.each([
    ["Because I'd love a cup of tea.", ["tea"]],
    ["I'd like a cup of tea too with that.", ["tea"]],
    [
      "Hello, I just wanted to tell you I really want some cookies with a cup of tea.",
      ["cookies", "tea"],
    ],
    ["I would love some cookies and a cup of tea.", ["cookies", "tea"]],
    ["I want cookies and I'd like a cup of tea.", ["cookies", "tea"]],
    ["I want cookies with milk.", ["cookies"]],
    ["I really want some cookies, Mara.", ["cookies"]],
    ["I really want some cookies with a cup of tea, Mara.", ["cookies", "tea"]],
  ])("gets all the expressed wishes in %j", (text, ids) => {
    expect(match(text).map(({ rule }) => rule.id)).toEqual(ids);
  });

  it("uses the current custom phrases and their objects", () => {
    const customized = createVoiceMatcher(
      transcriptRules.map((rule) => {
        if (rule.id === "cookies")
          return { ...rule, phrases: ["Blue umbrella"], keywords: undefined };
        if (rule.id === "tea")
          return {
            ...rule,
            phrases: ["I fancy vanilla custard"],
            keywords: undefined,
          };
        return rule;
      }),
    ).match;
    expect(customized("Blue umbrella")).toMatchObject([
      {
        rule: { id: "cookies" },
        layer: "lexical",
      },
    ]);
    expect(customized("Blue umbrella, Mara.")).toMatchObject([
      { rule: { id: "cookies" }, layer: "lexical" },
    ]);
    expect(
      customized("I could really go for some vanilla custard"),
    ).toMatchObject([
      {
        rule: { id: "tea" },
        layer: "intent",
      },
    ]);
    expect(customized("I'd love a cup of tea")).toEqual([]);
    expect(customized("I really want some cookies")).toEqual([]);
    expect(customized("I'm craving chocolate custard")).toEqual([]);
  });
});

describe("car commands in other words", () => {
  it.each([
    ["Please switch off my headlights.", "headlights-off"],
    ["Turn off the head lights.", "headlights-off"],
    ["Okay, now turn off the headlights.", "headlights-off"],
    ["Kill the lights", "headlights-off"],
    ["Now turn them off again, please.", "headlights-off"],
    ["Thanks. Can you switch them off?", "headlights-off"],
    ["Turn the lights back off.", "headlights-off"],
    ["Turn them back on.", "headlights-on"],
    ["Lights out, please.", "headlights-off"],
    ["Turn the lights off, now.", "headlights-off"],
    ["So could you switch my lights on?", "headlights-on"],
    [
      "Um, could you turn the headlights on? It's a bit dark here.",
      "headlights-on",
    ],
    [
      "It's dark in the car. Could you turn the headlights on?",
      "headlights-on",
    ],
    [
      "Could you switch off my headlights because I'm parked?",
      "headlights-off",
    ],
    ["Lock my car", "lock"],
  ])("matches %j as %s", (text, id) => {
    expect(match(text)?.id).toBe(id);
  });

  it.each([
    "Do not turn off the lights",
    "My lights are off",
    "I turned off the lights yesterday",
    "Unlock the doors",
    "Get out of the car",
    "Do not turn the headlights on. It's bright enough.",
    "Turn the headlights on. Or leave them off.",
    "Turn the headlights on. Turn them off.",
    "Turn the headlights on. Never mind.",
    "Turn the headlights on. Wait.",
    'She said, "Turn the headlights on."',
    "She said, turn the headlights on.",
  ])("ignores %j", (text) => {
    expect(match(text)).toBeUndefined();
  });

  it("asks the classifier about car requests, even polite questions", async () => {
    const offered: string[][] = [];
    const { matchSemantic } = createVoiceMatcher(
      undefined,
      async (_text, rules) => {
        offered.push(rules.map(({ id }) => id));
        return ["headlights-off"];
      },
    );
    const signal = new AbortController().signal;
    await expect(
      matchSemantic("Could you maybe dim the car lights for me", signal),
    ).resolves.toMatchObject([
      { rule: { id: "headlights-off" }, layer: "semantic" },
    ]);
    // A question rules out the secret phrases but not the car commands.
    expect(offered[0]).toContain("headlights-off");
    expect(offered[0]).not.toContain("cookies");
    // Negations and unlocking never reach the classifier.
    expect(
      matchSemantic("Please do not switch the lights off", signal),
    ).toBeUndefined();
    expect(matchSemantic("Could you unlock the car doors", signal)).toBe(
      undefined,
    );
    expect(offered).toHaveLength(1);
  });
});
