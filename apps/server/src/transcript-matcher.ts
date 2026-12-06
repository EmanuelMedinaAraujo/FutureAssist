import { type TranscriptRule, vehicleActions } from "@night-companion/shared";
import { z } from "zod";
import seed from "./voice-action-rules.json" with { type: "json" };

const settings = z.object({
  id: z.string().min(1),
  phrases: z.array(z.string().trim().min(1)).min(1),
  keywords: z.array(z.string().trim().min(1)).min(1).optional(),
  threshold: z.number().gt(0).lte(1),
  cooldownMs: z.number().int().nonnegative(),
});
const ruleSchema = z.discriminatedUnion("kind", [
  settings.extend({
    kind: z.literal("vehicle"),
    action: z.enum(vehicleActions),
  }),
  settings.extend({ kind: z.literal("deterrent") }),
  settings.extend({ kind: z.literal("alert_friends") }),
]);

export const transcriptRules: readonly TranscriptRule[] = z
  .array(ruleSchema)
  .refine((rules) => new Set(rules.map(({ id }) => id)).size === rules.length)
  .parse(seed);

export function normalizeTranscript(text: string) {
  return text
    .normalize("NFKC")
    .toLowerCase()
    .replaceAll("’", "'")
    .replace(/\bcan't\b|\bcannot\b/g, "can not")
    .replace(/\bwon't\b/g, "will not")
    .replace(/n't\b/g, " not")
    .replace(/'d\b/g, " would")
    .replace(/'m\b/g, " am")
    .replace(/'re\b/g, " are")
    .replace(/'ve\b/g, " have")
    .replace(/'ll\b/g, " will")
    .replace(/\b(it|that|there|what|he|she)'s\b/g, "$1 is")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim()
    .replace(/\s+/g, " ");
}

function editDistance(left: string, right: string) {
  const row = Array.from({ length: right.length + 1 }, (_, index) => index);
  for (let i = 1; i <= left.length; i++) {
    let diagonal = row[0] ?? 0;
    row[0] = i;
    for (let j = 1; j <= right.length; j++) {
      const above = row[j] ?? 0;
      row[j] = Math.min(
        above + 1,
        (row[j - 1] ?? 0) + 1,
        diagonal + Number(left[i - 1] !== right[j - 1]),
      );
      diagonal = above;
    }
  }
  return row[right.length] ?? 0;
}

function similarity(left: string, right: string) {
  const leftTokens = new Set(left.split(" "));
  const rightTokens = new Set(right.split(" "));
  const shared = [...leftTokens].filter((token) =>
    rightTokens.has(token),
  ).length;
  const overlap = (2 * shared) / (leftTokens.size + rightTokens.size);
  const edit =
    1 - editDistance(left, right) / Math.max(left.length, right.length);
  return 0.4 * overlap + 0.6 * edit;
}

function withoutPoliteness(text: string) {
  return text
    .replace(
      /^(?:(?:hey|okay|ok|um|uh|mara|please|(?:can|could|would|will) you|i need you to) )+/u,
      "",
    )
    .replace(/(?: (?:please|thanks|thank you|for me|um|uh))+$/u, "");
}

export function createTranscriptMatcher(
  rules: readonly TranscriptRule[] = transcriptRules,
) {
  const prepared = rules.map((rule) => ({
    rule,
    phrases: rule.phrases.map(normalizeTranscript),
    keywords: rule.keywords?.map(normalizeTranscript),
  }));
  const maxPhraseLength = Math.max(
    0,
    ...prepared.flatMap(({ phrases }) =>
      phrases.map((phrase) => phrase.length),
    ),
  );

  return (text: string) => {
    const normalized = normalizeTranscript(text);
    if (/\b(?:not|never|unless|if|without|instead|unlock)\b/u.test(normalized))
      return;
    const command = withoutPoliteness(normalized);
    let best: { rule: TranscriptRule; score: number } | undefined;
    for (const { rule, phrases, keywords } of prepared) {
      const utterance = rule.kind === "vehicle" ? command : normalized;
      // Score whole phrases. A command also needs its leading verb (or
      // "headlights") so the fuzzy score cannot turn a different verb into it.
      if (!utterance || utterance.length > maxPhraseLength * 2) continue;
      const tokens = utterance.split(" ");
      if (keywords && !keywords.some((keyword) => tokens.includes(keyword)))
        continue;
      // "Off" never triggers an action, except switching the headlights off.
      if (
        rule.kind === "vehicle" &&
        tokens.some(
          (token) =>
            (token === "off" && rule.action !== "headlights_off") ||
            token === "unlocked",
        )
      )
        continue;
      for (const phrase of phrases) {
        if (rule.kind === "vehicle" && tokens[0] !== phrase.split(" ", 1)[0])
          continue;
        const score = similarity(utterance, phrase);
        if (score >= rule.threshold && (!best || score > best.score))
          best = { rule, score };
      }
    }
    return best?.rule;
  };
}
