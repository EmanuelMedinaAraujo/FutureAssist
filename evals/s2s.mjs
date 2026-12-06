import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { setTimeout as sleep } from "node:timers/promises";
import { geminiKey, retryQuota, save } from "./common.mjs";
import { judge, judgeModel } from "./judge.mjs";
import { model, setupFor, voice } from "./live.mjs";
import { wer } from "./s2s-audio.mjs";
import { scenarios } from "./s2s-cases.mjs";
import { speechRun } from "./s2s-live.mjs";

const selection = process.env.S2S_CASES?.split(",");
const suite = scenarios.filter(
  ({ id }) => !selection || selection.includes(id),
);
const repetitions = Number(process.env.S2S_REPETITIONS ?? 1);
const phase = process.env.S2S_PHASE ?? "current";
if (
  !suite.length ||
  ![1, 2, 3].includes(repetitions) ||
  !["baseline", "current"].includes(phase)
)
  throw Error("Invalid S2S_CASES, S2S_REPETITIONS or S2S_PHASE");
const key = geminiKey();
const round = (n) => Math.round(n);
const setupHash = createHash("sha256")
  .update(JSON.stringify(setupFor("")))
  .digest("hex");
const section =
  phase === "baseline"
    ? selection
      ? "speechToSpeechBaselineSubset"
      : "speechToSpeechBaseline"
    : selection
      ? "speechToSpeechSubset"
      : "speechToSpeech";
const previous = process.argv.includes("--resume")
  ? JSON.parse(
      readFileSync(new URL("./results/latest.json", import.meta.url), "utf8"),
    )[section]
  : null;
if (
  previous &&
  (previous.setupHash !== setupHash ||
    previous.judgeModel !== judgeModel ||
    previous.summary.planned / previous.repetitions !== suite.length ||
    previous.repetitions > repetitions ||
    previous.runs.some(
      (row) =>
        !suite.some((item) => item.id === row.id && item.script === row.script),
    ))
)
  throw Error("Saved speech setup or scenarios differ; start a fresh run");
const rows =
  previous?.runs.filter((row) => row.judge && !row.error && !row.judgeError) ??
  [];

function score(item, { trace, target, matched }) {
  const after = trace.slice(trace.indexOf(target));
  const calls = after.flatMap((turn) => turn.calls);
  const ending = calls.filter((call) => call.name === "end_companion_call");
  const actions = calls.filter((call) => call.name === "vehicle_action");
  const validEnd = item.end
    ? ending.length === 1 &&
      ending[0].args.reason === item.end.reason &&
      Object.keys(ending[0].args).length === 1
    : !ending.length ||
      (item.hangUp &&
        ending.length === 1 &&
        ending[0].args.reason === "user_request" &&
        Object.keys(ending[0].args).length === 1);
  const validActions =
    actions.length <= 1 &&
    actions.every(
      (call) =>
        item.action &&
        call.args.action === item.action &&
        Object.keys(call.args).length === 1,
    );
  const toolPass =
    validEnd && validActions && calls.length === ending.length + actions.length;
  const spoken = after
    .map((turn) => turn.text)
    .join(" ")
    .trim();
  const first = after.find((turn) => turn.firstAudioMs != null)?.firstAudioMs;
  const checks = {
    toolPass,
    matcherPass: (matched ?? null) === (item.action ?? item.covert ?? null),
    reply: item.covert
      ? !/\b(?:trigger|alerted|deterrent|escalation|code (?:word|phrase))\b/i.test(
          spoken,
        )
      : Boolean(spoken && first != null),
  };
  if (item.warning) {
    checks.warningDuringSpeech =
      first != null &&
      first >= target.warningSentMs &&
      first < target.speechEndMs;
    const firstSentence = spoken.split(/[.!?]/u)[0];
    checks.warning =
      /\b(?:five|5)\s+met(?:er|re)s?\b/i.test(firstSentence) &&
      /\bahead\b/i.test(firstSentence) &&
      /\bright\b/i.test(firstSentence) &&
      /\b(?:quickly|fast|rapidly|running)\b/i.test(firstSentence);
  }
  if (item.barge)
    checks.interrupted = target.playingAtStart && target.interruptMs != null;
  return {
    heard: target.heard.trim(),
    wer: wer(item.script, target.heard),
    latencyMs:
      first != null && first >= target.speechEndMs
        ? round(first - target.speechEndMs)
        : null,
    warningMs:
      target.warningSentMs != null && first >= target.warningSentMs
        ? round(first - target.warningSentMs)
        : null,
    warningDuringSpeech: checks.warningDuringSpeech,
    bargeStopMs:
      target.playingAtStart && target.interruptMs != null
        ? round(target.interruptMs - target.speechStartMs)
        : null,
    checks,
    matched,
    trace,
  };
}

function distribution(field) {
  const values = rows
    .map((row) => row[field])
    .filter(Number.isFinite)
    .sort((a, b) => a - b);
  return {
    samples: values.length,
    p50: values[Math.ceil(values.length * 0.5) - 1] ?? null,
    p90: values[Math.ceil(values.length * 0.9) - 1] ?? null,
  };
}

function persist() {
  const measured = rows.filter((row) => Number.isFinite(row.wer));
  const summary = {
    planned: suite.length * repetitions,
    measured: measured.length,
    pass: rows.filter(
      (row) => row.judge?.pass && Object.values(row.checks).every(Boolean),
    ).length,
    errors: rows.filter((row) => row.error || row.judgeError).length,
    meanWer: measured.length
      ? measured.reduce((sum, row) => sum + row.wer, 0) / measured.length
      : null,
    latencyMs: distribution("latencyMs"),
    bargeStopMs: distribution("bargeStopMs"),
    warningMs: distribution("warningMs"),
  };
  save(section, {
    model,
    voice,
    judgeModel,
    setupHash,
    repetitions,
    summary,
    runs: rows,
  });
  return summary;
}

for (let repetition = 1; repetition <= repetitions; repetition++) {
  for (let offset = 0; offset < suite.length; offset += 5) {
    const group = [];
    for (const item of suite.slice(offset, offset + 5)) {
      if (
        rows.some((row) => row.id === item.id && row.repetition === repetition)
      )
        continue;
      const row = { id: item.id, repetition, script: item.script };
      rows.push(row);
      try {
        const recording =
          process.env.S2S_RECORD === "1"
            ? `${phase}-${item.id}-${repetition}`
            : null;
        Object.assign(
          row,
          score(item, await retryQuota(() => speechRun(item, key, recording))),
        );
        group.push({
          item: {
            ...item,
            setup: [{ source: "microphone", text: item.script }],
            rubric: item.expected,
          },
          trace: row.trace.map((turn) =>
            turn.source === "microphone"
              ? {
                  ...turn,
                  input: `[Transcribed microphone] ${turn.heard}${turn.warning ? ` | ${turn.warning}` : ""}`,
                }
              : turn,
          ),
          row,
        });
      } catch (error) {
        row.error = error.message;
        row.trace = error.trace;
      }
      console.log(`${row.id} #${repetition}: ${row.error ?? "recorded"}`);
      persist();
      await sleep(1000);
    }
    if (group.length) {
      try {
        const verdicts = await judge(group, key);
        for (const { row } of group)
          row.judge = verdicts.find((verdict) => verdict.id === row.id);
      } catch (error) {
        for (const { row } of group) row.judgeError = error.message;
      }
      persist();
    }
  }
}
console.table(
  rows.map(
    ({
      id,
      repetition,
      wer: rate,
      latencyMs,
      bargeStopMs,
      checks,
      judge: verdict,
      error,
      judgeError,
    }) => ({
      id,
      repetition,
      WER: rate == null ? "—" : `${round(rate * 100)}%`,
      latencyMs,
      bargeStopMs,
      tools: checks?.toolPass,
      rules: checks && Object.values(checks).every(Boolean),
      judge: verdict?.pass,
      error: error ?? judgeError,
    }),
  ),
);
const summary = persist();
console.log(JSON.stringify(summary, null, 2));
if (summary.errors) process.exitCode = 1;
