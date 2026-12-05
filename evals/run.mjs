import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { setTimeout as sleep } from "node:timers/promises";
import { cases, geminiKey, retryQuota, save } from "./common.mjs";
import { judge, judgeModel } from "./judge.mjs";
import { model, runLive, setupFor, voice } from "./live.mjs";
import { scoreRun } from "./scoring.mjs";
import { promptSummary } from "./summary.mjs";

// EVAL_CASES=M01,M02 reruns a subset into results/latest.json under "promptSubset".
const only = process.env.EVAL_CASES?.split(",").map((id) => id.trim());
const suite = cases().filter((item) => !only || only.includes(item.id));
const suiteHash = createHash("sha256")
  .update(JSON.stringify(suite.map((item) => [item, setupFor(item.id)])))
  .digest("hex");
const key = geminiKey();
const retryErrors = !only && process.argv.includes("--retry-errors");
const saved = retryErrors
  ? JSON.parse(
      readFileSync(new URL("./results/latest.json", import.meta.url), "utf8"),
    ).prompt
  : null;
if (
  saved &&
  (saved.model !== model ||
    saved.voice !== voice ||
    saved.judgeModel !== judgeModel ||
    saved.suiteHash !== suiteHash ||
    saved.runs.length > 3 * suite.length)
)
  throw Error(
    "Saved fixtures or Live configuration differ. Start a fresh evaluation.",
  );
const rows = saved?.runs ?? [];
const start = Date.now();
const persist = (summary) =>
  save(only ? "promptSubset" : "prompt", {
    model,
    voice,
    judgeModel,
    suiteHash,
    repetitions: 3,
    elapsedMs: (saved?.elapsedMs ?? 0) + Date.now() - start,
    summary,
    runs: rows,
  });
for (let repetition = 1; repetition <= 3; repetition++) {
  for (let offset = 0; offset < suite.length; offset += 5) {
    const group = [];
    for (const item of suite.slice(offset, offset + 5)) {
      let row = rows.find(
        (r) => r.id === item.id && r.repetition === repetition,
      );
      if (row?.judge && !row.error) continue;
      if (!row) {
        row = { id: item.id, category: item.category, repetition };
        rows.push(row);
      } else if (row.error) {
        row.priorErrors ??= [];
        row.priorErrors.push({
          message: row.error,
          partialTrace: row.partialTrace,
        });
        delete row.error;
        delete row.partialTrace;
      }
      const trialStarted = Date.now();
      try {
        row.trace ??= await retryQuota(() => runLive(item, key));
        group.push({ item, trace: row.trace, row });
      } catch (error) {
        row.error = error.message;
        row.partialTrace = error.trace;
        row.status = "error";
      }
      console.log(`Run ${repetition} ${item.id} ${row.error ?? "recorded"}`);
      persist();
      await sleep(Math.max(0, 3500 - (Date.now() - trialStarted)));
    }
    if (group.length) {
      try {
        const verdicts = await judge(group, key);
        for (const { item, row } of group)
          row.judge = verdicts.find((v) => v.id === item.id);
      } catch (error) {
        for (const { row } of group) {
          row.error = error.message;
        }
      }
      for (const { item, row } of group)
        Object.assign(row, scoreRun(item, row));
      persist();
    }
  }
}
for (const row of rows)
  Object.assign(
    row,
    scoreRun(
      suite.find((i) => i.id === row.id),
      row,
    ),
  );
const summary = promptSummary(rows);
persist(summary);
console.table(summary.categories);
console.table(summary.cases);
console.log("Overall", summary.overall);
if (summary.overall.error) process.exitCode = 1;
