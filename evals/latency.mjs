import { spawn } from "node:child_process";
import { setTimeout as sleep } from "node:timers/promises";
import { envFile, retryQuota, save } from "./common.mjs";

import { intervals, latencySummary } from "./summary.mjs";

function once() {
  const env = { ...process.env, GEMINI_LIVE_MODEL: "gemini-4-live" };
  delete env.GEMINI_API_KEY; // The E2E server loads its key from --env-file.
  const child = spawn(
    process.execPath,
    [
      "--import",
      "./evals/observe-latency.mjs",
      "e2e/voice.mjs",
      "--provider",
      "gemini",
      "--env-file",
      envFile,
    ],
    { stdio: ["ignore", "pipe", "pipe"], env },
  );
  return new Promise((resolve, reject) => {
    let output = "";
    for (const stream of [child.stdout, child.stderr])
      stream.on("data", (chunk) => {
        output += chunk;
      });
    child.once("error", () => reject(Error("Could not start voice E2E")));
    child.once("close", (code) => {
      const timestamps = JSON.parse(
        output.match(/^BENCH_TIMESTAMPS (.+)$/m)?.[1] ?? "{}",
      );
      const ms = {};
      for (const [label, [start, end]] of Object.entries(intervals))
        if (timestamps[end] >= timestamps[start])
          ms[label] = Math.round(timestamps[end] - timestamps[start]);
      if (code !== 0 && /HTTP 429|RESOURCE_EXHAUSTED/i.test(output)) {
        reject(
          Object.assign(Error("E2E provider rate limit"), { quota: true }),
        );
        return;
      }
      const passed = code === 0 && Object.keys(ms).length === 4;
      // Preserve the failure stage, never arbitrary browser errors or connection URLs.
      const stage = output.match(
        /Timed out waiting for ([A-Za-z0-9 '’→_-]+)\./,
      )?.[1];
      resolve({
        passed,
        timestamps,
        ms,
        ...(!passed && {
          error: stage
            ? `Timed out waiting for ${stage}`
            : `E2E failed or missing timestamps (exit ${code})`,
        }),
      });
    });
  });
}
const runs = [];
for (let i = 1; i <= 5; i++) {
  if (i > 1) await sleep(5000);
  let row;
  try {
    row = await retryQuota(once);
  } catch (error) {
    row = { passed: false, error: error.message, ms: {} };
  }
  console.log("Browser trial", i, row);
  runs.push(row);
}
const metrics = latencySummary(runs);
console.table(metrics);
save("latency", {
  model: "gemini-4-live",
  percentile: "nearest rank",
  runs,
  metrics,
});
if (runs.some((r) => !r.passed)) process.exitCode = 1;
