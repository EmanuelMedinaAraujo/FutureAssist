import { spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { parseArgs, parseEnv } from "node:util";
import { chromium } from "playwright";
import { awaitValue, compareTrial } from "./compare-browser.mjs";

const { values } = parseArgs({
  options: {
    "env-file": { type: "string", default: ".env" },
    providers: { type: "string", default: "gemini,elevenlabs,gpt-live" },
    modes: { type: "string", default: "walkthrough,decline,barge,drop" },
    repetitions: { type: "string", default: "3" },
    output: {
      type: "string",
      default: "evals/results/voice-comparison.local.json",
    },
    origin: { type: "string" },
  },
});
const providers = values.providers.split(",");
const modes = values.modes.split(",");
const repeats = Number(values.repetitions);
if (
  !providers.every((name) =>
    ["gemini", "elevenlabs", "gpt-live"].includes(name),
  ) ||
  !modes.every((mode) =>
    ["walkthrough", "decline", "barge", "drop", "arrival"].includes(mode),
  ) ||
  !Number.isInteger(repeats) ||
  repeats < 1 ||
  repeats > 30
)
  throw new Error(
    "Use valid providers, modes and 1–30 walkthrough repetitions.",
  );

const root = new URL("../", import.meta.url);
const output = resolve(values.output);
const data = { startedAt: new Date().toISOString(), preflight: {}, trials: [] };
let server, browser, directory, origin;
const save = async () => {
  await mkdir(dirname(output), { recursive: true });
  await writeFile(output, `${JSON.stringify(data, null, 2)}\n`);
};

try {
  if (values.origin) origin = new URL(values.origin).origin;
  else {
    const env = existsSync(values["env-file"])
      ? parseEnv(await readFile(values["env-file"], "utf8"))
      : {};
    const listener = createServer().listen(0, "127.0.0.1");
    await once(listener, "listening");
    const { port } = listener.address();
    await new Promise((resolve) => listener.close(resolve));
    origin = `http://127.0.0.1:${port}`;
    directory = await mkdtemp(join(tmpdir(), "nc-compare-"));
    server = spawn(
      process.execPath,
      [fileURLToPath(new URL("apps/server/dist/index.js", root))],
      {
        cwd: directory,
        env: {
          ...env,
          ...process.env,
          NODE_ENV: "production",
          BIND_HOST: "127.0.0.1",
          PORT: String(port),
          VOICE_PROVIDER: providers[0],
          GPT_LIVE_ORIGIN: origin,
          TELEGRAM_BOT_TOKEN: "",
        },
        stdio: "ignore",
      },
    );
  }
  await awaitValue(
    "benchmark server",
    async () =>
      (
        await fetch(`${origin}/api/health`, {
          signal: AbortSignal.timeout(600),
        }).catch(() => undefined)
      )?.ok,
  );
  for (const provider of providers) {
    const response = await fetch(
      `${origin}/api/preflight?provider=${provider}`,
      { signal: AbortSignal.timeout(45_000) },
    );
    const check = await response.json();
    data.preflight[provider] = {
      model: check.providers?.find(({ id }) => id === provider)?.model,
      issue:
        check.checks?.find(({ status }) => status !== "ok")?.hint ??
        (!response.ok ? `HTTP ${response.status}` : null),
    };
    console.log("Preflight", provider, data.preflight[provider]);
  }
  await save();
  browser = await chromium.launch({
    executablePath:
      !existsSync(chromium.executablePath()) && existsSync("/usr/bin/chromium")
        ? "/usr/bin/chromium"
        : undefined,
    args: [
      "--autoplay-policy=no-user-gesture-required",
      "--use-gl=angle",
      "--enable-unsafe-swiftshader",
    ],
  });
  data.browser = browser.version();

  for (const mode of modes) {
    const rounds = mode === "walkthrough" ? repeats : 1;
    for (let round = 1; round <= rounds; round++) {
      for (let offset = 0; offset < providers.length; offset++) {
        const provider = providers[(offset + round - 1) % providers.length];
        if (data.preflight[provider].issue) continue;
        const page = await browser.newPage({
          viewport: { width: 960, height: 640 },
        });
        page.setDefaultTimeout(15_000);
        console.log("Running", provider, mode, round);
        try {
          const trial = await compareTrial(page, origin, provider, mode, round);
          data.trials.push(trial);
          console.log(
            JSON.stringify({
              provider,
              mode,
              round,
              checks: trial.checks,
              error: trial.error,
            }),
          );
        } finally {
          await page.close();
          await save();
        }
        await sleep(900);
      }
    }
  }
  data.finishedAt = new Date().toISOString();
  await save();
  if (
    Object.values(data.preflight).some(({ issue }) => issue) ||
    data.trials.some(({ error }) => error)
  )
    process.exitCode = 1;
} finally {
  await browser?.close();
  if (server?.exitCode === null) {
    server.kill();
    await once(server, "exit");
  }
  if (directory) await rm(directory, { recursive: true, force: true });
}
