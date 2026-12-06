import { readFileSync } from "node:fs";
import { setTimeout as sleep } from "node:timers/promises";
import { createGeminiPhraseClassifier } from "../apps/server/src/semantic-phrase.ts";
import {
  createTranscriptMatcher,
  createVoiceMatcher,
  transcriptRules,
} from "../apps/server/src/transcript-matcher.ts";
import { save } from "./common.mjs";

const live = process.argv.includes("--semantic");
const key = process.env.GEMINI_API_KEY?.trim();
if (live && !key)
  throw new Error(
    "Load GEMINI_API_KEY with node --env-file before using --semantic.",
  );

const calls = [];
let lastCall;
let status;
const classifier = live
  ? createGeminiPhraseClassifier(key, fetch, (outcome) => {
      status = outcome;
    })
  : undefined;
const matcher = createVoiceMatcher(
  transcriptRules,
  classifier &&
    (async (text, rules, signal) => {
      const elapsed = performance.now() - (lastCall ?? -Infinity);
      if (elapsed < 4100) await sleep(4100 - elapsed);
      lastCall = performance.now();
      status = undefined;
      const id = await classifier(text, rules, signal);
      calls.push({ text, status, ms: performance.now() - lastCall });
      return id;
    }),
);
const baseline = createTranscriptMatcher();
const labels = transcriptRules.map(({ id }) => id);
const codeLabels = transcriptRules
  .filter(({ kind }) => kind !== "vehicle")
  .map(({ id }) => id);
const carLabels = transcriptRules
  .filter(({ kind }) => kind === "vehicle")
  .map(({ id }) => id);
const data = readFileSync(new URL("./matcher.tsv", import.meta.url), "utf8")
  .trimEnd()
  .split("\n")
  .slice(1);
const predictions = [];
for (const line of data) {
  const [target, group, text] = line.split("\t");
  const expected = target === "none" ? [] : target.split(",");
  if (expected.some((id) => !labels.includes(id)) || !text || !group)
    throw Error("Invalid matcher label");
  const immediate = matcher.match(text);
  const semantic = live
    ? await matcher.matchSemantic(text, new AbortController().signal, immediate)
    : [];
  const lexical = baseline(text);
  predictions.push({
    expected,
    group,
    text,
    lexical: lexical ? [lexical.id] : [],
    intent: immediate.map(({ rule }) => rule.id),
    ...(live && {
      semantic: [...immediate, ...(semantic ?? [])].map(({ rule }) => rule.id),
    }),
  });
}

function metrics(tp, fp, fn) {
  const ratio = (n, d) => (d ? n / d : null);
  return {
    tp,
    fp,
    fn,
    precision: ratio(tp, tp + fp),
    recall: ratio(tp, tp + fn),
    f1: ratio(2 * tp, 2 * tp + fp + fn),
  };
}
function evaluate(layer) {
  const perRule = Object.fromEntries(
    labels.map((id) => [
      id,
      metrics(
        predictions.filter(
          (r) => r.expected.includes(id) && r[layer].includes(id),
        ).length,
        predictions.filter(
          (r) => r[layer].includes(id) && !r.expected.includes(id),
        ).length,
        predictions.filter(
          (r) => r.expected.includes(id) && !r[layer].includes(id),
        ).length,
      ),
    ]),
  );
  function summary(ids) {
    const sum = (key) => ids.reduce((s, id) => s + perRule[id][key], 0);
    return metrics(sum("tp"), sum("fp"), sum("fn"));
  }
  return {
    perRule,
    overall: summary(labels),
    codePhrases: summary(codeLabels),
    carCommands: summary(carLabels),
    confusions: predictions
      .filter(
        (r) =>
          r.expected.length !== r[layer].length ||
          r.expected.some((id) => !r[layer].includes(id)),
      )
      .map(({ expected, group, text, [layer]: predicted }) => ({
        expected,
        group,
        text,
        predicted,
      })),
  };
}
function median(values) {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  return (
    (sorted[Math.floor((sorted.length - 1) / 2)] +
      sorted[Math.floor(sorted.length / 2)]) /
    2
  );
}

const layers = live ? ["lexical", "intent", "semantic"] : ["lexical", "intent"];
const results = Object.fromEntries(
  layers.map((layer) => [layer, evaluate(layer)]),
);
const statuses = Object.groupBy(calls, (call) => call.status);
const latency = {
  calls: calls.length,
  statusCounts: Object.fromEntries(
    Object.entries(statuses).map(([outcome, samples]) => [
      outcome,
      samples.length,
    ]),
  ),
  medianMs: median(calls.map(({ ms }) => ms)),
  medianSuccessfulMs: median((statuses.ok ?? []).map(({ ms }) => ms)),
};
save(live ? "matcherSemantic" : "matcher", {
  size: predictions.length,
  layers: results,
  ...(live && { latency, calls }),
});
console.table(
  Object.fromEntries(layers.map((layer) => [layer, results[layer].overall])),
);
console.log("Code phrases");
console.table(
  Object.fromEntries(
    layers.map((layer) => [layer, results[layer].codePhrases]),
  ),
);
console.table(results[layers.at(-1)].confusions);
if (live) {
  console.log("Gemini fallback", latency);
  if (!statuses.ok?.length) process.exitCode = 1;
}
