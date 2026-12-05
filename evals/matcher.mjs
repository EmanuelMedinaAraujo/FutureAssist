import { readFileSync } from "node:fs";
import {
  createTranscriptMatcher,
  transcriptRules,
} from "../apps/server/src/transcript-matcher.ts";
import { save } from "./common.mjs";

const match = createTranscriptMatcher();
const labels = transcriptRules.map((r) => r.id);
const data = readFileSync(new URL("./matcher.tsv", import.meta.url), "utf8")
  .trimEnd()
  .split("\n")
  .slice(1);
const predictions = data.map((line) => {
  const [expected, group, text] = line.split("\t");
  if (![...labels, "none"].includes(expected) || !text || !group)
    throw Error("Invalid matcher label");
  return { expected, group, text, predicted: match(text)?.id ?? "none" };
});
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
const perRule = Object.fromEntries(
  labels.map((id) => {
    const tp = predictions.filter(
      (r) => r.expected === id && r.predicted === id,
    ).length;
    return [
      id,
      metrics(
        tp,
        predictions.filter((r) => r.predicted === id && r.expected !== id)
          .length,
        predictions.filter((r) => r.expected === id && r.predicted !== id)
          .length,
      ),
    ];
  }),
);
const sum = (key) => Object.values(perRule).reduce((s, r) => s + r[key], 0);
const overall = metrics(sum("tp"), sum("fp"), sum("fn"));
const confusions = predictions.filter((r) => r.predicted !== r.expected);
save("matcher", { size: predictions.length, perRule, overall, confusions });
console.table({ ...perRule, overall });
console.table(confusions);
