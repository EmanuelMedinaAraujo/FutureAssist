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

type PhraseRule = Exclude<TranscriptRule, { kind: "vehicle" }>;

export type TranscriptMatch = {
  rule: TranscriptRule;
  layer: "lexical" | "intent" | "semantic";
};

export type PhraseClassifier = (
  text: string,
  rules: readonly TranscriptRule[],
  signal: AbortSignal,
) => Promise<readonly string[] | undefined>;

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
      /^(?:(?:hey|okay|ok|alright|right|so|and|now|then|just|um|uh|mara|please|thanks|thank you|(?:can|could|would|will) you|would you mind|i need you to|i would like you to|go ahead and) )+/u,
      "",
    )
    .replace(/(?: (?:please|thanks|thank you|for me|now|um|uh))+$/u, "");
}

const quoted = /(?:^|[\s,:])(?:["“][^"”]+["”]|['‘].+?['’])(?=$|[\s,.!?])/su;
const retractsCommand =
  /\b(?:never mind|cancel (?:it|that)|forget (?:it|that)|hold off)\b|\b(?:wait|stop)(?: now)?$/u;

/**
 * Car commands compare without articles and with one spelling of lights.
 * Only the lights switch on and off, so "turn them off" means the lights,
 * and "back" or "again" add nothing.
 */
function canonicalCommand(text: string) {
  return text
    .replace(/\bhead lights?\b/gu, (word) =>
      word.endsWith("s") ? "headlights" : "headlight",
    )
    .replace(/\b(turn|switch) them (back )?(on|off)\b/gu, "$1 the lights $3")
    .replace(/\b(lights?|headlights?) back (on|off)\b/gu, "$1 $2")
    .replace(/ again$/u, "")
    .replace(/\b(?:my|our|your|those|these|the)\b/gu, "the")
    .replace(/\bswitching\b/gu, "switch")
    .replace(/\bturning\b/gu, "turn");
}

export function createTranscriptMatcher(
  rules: readonly TranscriptRule[] = transcriptRules,
) {
  const prepared = rules.map((rule) => ({
    rule,
    phrases: rule.phrases.map((phrase) =>
      rule.kind === "vehicle"
        ? canonicalCommand(normalizeTranscript(phrase))
        : normalizeTranscript(phrase),
    ),
    keywords: rule.keywords?.map(normalizeTranscript),
  }));
  const maxPhraseLength = Math.max(
    0,
    ...prepared.flatMap(({ phrases }) =>
      phrases.map((phrase) => phrase.length),
    ),
  );
  const commandStarts = new Set(
    prepared.flatMap(({ rule, phrases }) =>
      rule.kind === "vehicle"
        ? phrases.map((phrase) => phrase.split(" ", 1)[0])
        : [],
    ),
  );

  return (text: string) => {
    const normalized = normalizeTranscript(text);
    if (/\b(?:not|never|unless|if|without|instead|unlock)\b/u.test(normalized))
      return;
    const wholeCommand = canonicalCommand(withoutPoliteness(normalized));
    const clauses = text
      .split(/[,.!?;]+|\s+(?:because|since)\s+/iu)
      .map((clause) =>
        canonicalCommand(withoutPoliteness(normalizeTranscript(clause))),
      )
      .filter((clause) => commandStarts.has(clause.split(" ", 1)[0]));
    // Omit explanatory clauses only for a single direct, unquoted command.
    const command = retractsCommand.test(normalized)
      ? ""
      : clauses.length === 1 &&
          !quoted.test(text) &&
          !/\b(?:or|said|says|told|asked|quoted|wrote)\b/u.test(normalized)
        ? (clauses[0] ?? wholeCommand)
        : wholeCommand;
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

const adverbs =
  "(?:(?:just|really|quite|definitely|honestly|absolutely|seriously|actually|so) )*";
const presentWish = new RegExp(
  `^(?:i ${adverbs}(?:do ${adverbs})?(?:want|need|fancy|feel like|am ${adverbs}(?:craving|dying for|in the mood for))|(?:i )?could ${adverbs}(?:go for|do with|murder|kill for|use|eat|drink)|(?:i )?would ${adverbs}(?:want|love|like|enjoy)|(?:i am )?${adverbs}craving) (.+)$`,
  "u",
);
const appealingObject = new RegExp(
  `^(.+) (?:would ${adverbs}(?:be ${adverbs}(?:lovely|nice|great|perfect|amazing|wonderful|good)|hit the spot)|sounds? ${adverbs}(?:pretty )?(?:good|great|lovely|nice|perfect|amazing|wonderful))$`,
  "u",
);
const personalRequest =
  /^(?:(?:can|could|may) i (?:please )?(?:have|get)|(?:(?:can|could|would|will) you )?(?:please )?(?:get|bring|make|pour|fetch) me) (.+)$/u;
const filler = /^(?:(?:oh|hey|well|hmm|mm|mmm|hello|mara|okay|ok|um|uh) )+/u;
const timeAndPoliteness =
  /(?: (?:right now|just now|now|at the moment|please|though|for me|to eat|to drink|too|as well|with (?:it|that)))+$/u;
const wishLeadIn =
  /^i (?:just )?(?:want|wanted) to (?:tell you|say) (?:that )?/u;
const conversationLeadIn = /^(?:(?:not now|no thanks) but|because) /u;
const additive = / (?:and|with|plus) /u;
const determiners = /^(?:(?:a|an|the|some|sum|one|two|few|couple|of) )+/u;
const descriptors =
  "(?:(?:nice|good|fresh|hot|warm|cold|iced|little|big|freshly|baked|chocolate|chip|homemade|buttery|shortbread|steaming|strong|black|green|herbal|milky|sweet) )*";
const defaultObjects = new Map([
  ["cookies", new RegExp(`^${descriptors}(?:cookies?|biscuits?)$`, "u")],
  [
    "tea",
    new RegExp(
      `^${descriptors}(?:(?:cup|mug|pot|spot) (?:of |a )?${descriptors})?(?:tea|tee|cuppa|brew|chai)(?: tea)?$`,
      "u",
    ),
  ],
]);
const negatedOrConditional =
  /\b(?:not|never|unless|if|without|instead|no longer)\b/u;
const indirectSpeech =
  /^(?:(?:do|does|did|would|could|can|will|should|are|is) (?:you|he|she|they|we)|(?:you|he|she|they|we) (?:would|want|love|could|like|need|say|said|are|were|fancy)|i (?:(?:really|once|just) )?(?:said|told|asked|loved|wanted|used to|made|baked|had|was))\b/u;
const differentMeaning =
  /\b(?:cookie (?:crumbles|cutter|bake off)|(?:cookies?|biscuits?) recipes?|recipes? for (?:cookies?|biscuits?)|spill(?:ed|ing)? the tea|cup of tea in the morning)\b/u;
const trailingAddress = /[\s,]+mara[.!?,]*$/iu;

const carWords =
  /\b(?:lights?|headlights?|lamps?|beams?|horn|honk|hoot|beep|flash|blink|lock|doors?|car)\b/u;

/** Worth asking the classifier about a car command: no negation or unlock. */
function carRequest(text: string) {
  return (
    carWords.test(text) &&
    !negatedOrConditional.test(text) &&
    !retractsCommand.test(text) &&
    !/\bunlock/u.test(text)
  );
}

function isIndirect(text: string) {
  return (
    negatedOrConditional.test(text) ||
    (indirectSpeech.test(text) && !personalRequest.test(text))
  );
}

function withoutWishLeadIn(text: string) {
  return text
    .replace(filler, "")
    .replace(conversationLeadIn, "")
    .replace(filler, "")
    .replace(wishLeadIn, "");
}

function wishObject(text: string) {
  const clean = withoutWishLeadIn(text)
    .replace(timeAndPoliteness, "")
    .replace(/^id /u, "i would ");
  if (isIndirect(clean)) return;
  return (
    presentWish.exec(clean)?.[1] ??
    appealingObject.exec(clean)?.[1] ??
    personalRequest.exec(clean)?.[1]
  )?.replace(determiners, "");
}

function preparePhrase(rule: PhraseRule) {
  const phrases = rule.phrases.map(normalizeTranscript);
  const original = transcriptRules.find(({ id }) => id === rule.id);
  const defaultObject = defaultObjects.get(rule.id);
  if (
    defaultObject &&
    original &&
    phrases[0] === normalizeTranscript(original.phrases[0] ?? "")
  ) {
    return {
      rule,
      exactCustom: [],
      matchesIntent: (object: string) => defaultObject.test(object),
    };
  }
  const objects = phrases.map(
    (phrase) => wishObject(phrase) ?? phrase.replace(determiners, ""),
  );
  return {
    rule,
    exactCustom: phrases,
    matchesIntent: (object: string) => objects.includes(object),
  };
}

export function createVoiceMatcher(
  rules: readonly TranscriptRule[] = transcriptRules,
  classify?: PhraseClassifier,
) {
  const lexical = createTranscriptMatcher(rules);
  const phrases = rules.filter((rule) => rule.kind !== "vehicle");
  const vehicles = rules.filter((rule) => rule.kind === "vehicle");
  const prepared = phrases.map(preparePhrase);
  const onlyDefaults = prepared.every(
    ({ exactCustom }) => exactCustom.length === 0,
  );
  return {
    match(text: string): TranscriptMatch[] {
      const utterance = text.trim();
      const wishText = utterance.replace(trailingAddress, "");
      if (quoted.test(wishText)) return [];
      const rule = lexical(text);
      if (rule?.kind === "vehicle") return [{ rule, layer: "lexical" }];

      const normalized = normalizeTranscript(text);
      if (isIndirect(withoutWishLeadIn(normalized))) return [];
      // The speaker can address Mara after the phrase as well as before it.
      const wish =
        wishText === utterance ? normalized : normalizeTranscript(wishText);
      const object = wishObject(wish);
      const whole = prepared.filter(
        (item) =>
          item.exactCustom.includes(normalized) ||
          item.exactCustom.includes(wish) ||
          (object && item.matchesIntent(object)),
      );
      // Shared configured phrases are ambiguous. A compound wish can name
      // distinct objects, each of which can match a separate code.
      if (whole.length > 1) return [];
      const candidates =
        whole.length === 1
          ? whole
          : (object ?? wish).split(additive).flatMap((part) => {
              const wanted =
                wishObject(part) ?? (object && part.replace(determiners, ""));
              const matching = prepared.filter(
                (item) =>
                  item.exactCustom.includes(part) ||
                  (wanted && item.matchesIntent(wanted)),
              );
              return matching.length === 1 ? matching : [];
            });

      return [...new Set(candidates)].map((item) => ({
        rule: item.rule,
        layer:
          item.rule === rule ||
          item.exactCustom.includes(normalized) ||
          item.exactCustom.includes(wish)
            ? "lexical"
            : "intent",
      }));
    },
    matchSemantic(
      text: string,
      signal: AbortSignal,
      matched: readonly TranscriptMatch[] = [],
    ) {
      if (!classify || signal.aborted) return;
      const normalized = normalizeTranscript(text);
      const words = normalized.split(" ").length;
      if (
        words <= 2 ||
        words > 40 ||
        quoted.test(text.trim().replace(trailingAddress, ""))
      )
        return;
      const spoken = withoutWishLeadIn(normalized);
      if (matched.length && !additive.test(wishObject(normalized) ?? ""))
        return;
      const candidates = [
        ...(isIndirect(spoken) ||
        (onlyDefaults && differentMeaning.test(normalized))
          ? []
          : phrases.filter(
              (rule) => !matched.some((hit) => hit.rule === rule),
            )),
        ...(!matched.length && carRequest(spoken) ? vehicles : []),
      ];
      if (!candidates.length) return;
      return classify(text, candidates, signal).then(
        (ids): TranscriptMatch[] => {
          if (!ids || signal.aborted) return [];
          const selected = candidates.filter((rule) => ids.includes(rule.id));
          const vehicleCount = selected.filter(
            (rule) => rule.kind === "vehicle",
          ).length;
          return selected
            .filter((rule) => rule.kind !== "vehicle" || vehicleCount === 1)
            .map((rule) => ({ rule, layer: "semantic" }));
        },
      );
    },
  };
}
