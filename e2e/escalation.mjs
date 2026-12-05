import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { chromium } from "playwright";

const { values } = parseArgs({
  options: { "env-file": { type: "string" }, screenshots: { type: "boolean" } },
});
const root = new URL("../", import.meta.url);
const fixture = fileURLToPath(
  new URL("./fixtures/tea-alert.wav", import.meta.url),
);
const envFile = values["env-file"] ?? fileURLToPath(new URL(".env", root));
const directory = await mkdtemp(join(tmpdir(), "night-companion-e2e-"));
const startedAt = performance.now();
const deadline = startedAt + 54_000;
const records = [];
const timings = {};
let server;
let browser;

async function port() {
  const listener = createServer();
  await new Promise((resolve, reject) => {
    listener.once("error", reject);
    listener.listen(0, "127.0.0.1", resolve);
  });
  const result = listener.address().port;
  await new Promise((resolve) => listener.close(resolve));
  return result;
}

async function until(description, check) {
  while (performance.now() < deadline) {
    const value = await check();
    if (value) return value;
    if (server?.exitCode !== null || server?.signalCode !== null)
      throw new Error("The production server exited.");
    await sleep(30);
  }
  throw new Error(`Timed out waiting for ${description}.`);
}

function record(direction, payload) {
  try {
    const message = JSON.parse(String(payload));
    if (message.type !== "heartbeat")
      records.push({ direction, message, at: performance.now() });
  } catch {
    // All app frames exercised here are JSON.
  }
}

function event(direction, type, match) {
  return records.find(
    (r) =>
      r.direction === direction &&
      r.message.type === type &&
      (!match || match(r.message)),
  );
}

async function startDashboard(page, origin) {
  await page.goto(origin);
  await page.getByRole("button", { name: "Allow microphone" }).click();
  const start = page.getByRole("button", { name: "Start", exact: true });
  await until("startup checks", async () => {
    const failure = page.locator(
      '.check-row[data-status="error"], .check-row[data-status="warn"] .check-hint',
    );
    if (await failure.count())
      throw new Error(
        (await failure.first().textContent()) ?? "Startup check failed.",
      );
    return start.isEnabled();
  });
  await start.click();
  await page
    .getByRole("status")
    .filter({ hasText: /^Connected$/ })
    .waitFor();
}

async function run() {
  const number = await port();
  const origin = `http://127.0.0.1:${number}`;
  server = spawn(
    process.execPath,
    [
      `--env-file-if-exists=${envFile}`,
      fileURLToPath(new URL("apps/server/dist/index.js", root)),
    ],
    {
      cwd: directory,
      env: {
        ...process.env,
        NODE_ENV: "production",
        VOICE_PROVIDER: "gemini",
        TELEGRAM_BOT_TOKEN: "",
        PORT: String(number),
      },
      stdio: "ignore",
    },
  );
  await until(
    "the server to start",
    async () =>
      (
        await fetch(`${origin}/api/health`, {
          signal: AbortSignal.timeout(500),
        }).catch(() => undefined)
      )?.ok,
  );

  const systemChromium = "/usr/bin/chromium";
  const executablePath =
    !existsSync(chromium.executablePath()) && existsSync(systemChromium)
      ? systemChromium
      : undefined;
  browser = await chromium.launch({
    executablePath,
    args: [
      "--use-fake-ui-for-media-stream",
      "--use-fake-device-for-media-stream",
      `--use-file-for-fake-audio-capture=${fixture}`,
    ],
  });
  const page = await browser.newPage({
    viewport: { width: 1540, height: 900 },
  });
  page.setDefaultTimeout(5000);
  page.on("websocket", (socket) => {
    const url = new URL(socket.url());
    if (url.pathname !== "/ws" || url.host !== new URL(origin).host) return;
    socket.on("framesent", ({ payload }) => record("sent", payload));
    socket.on("framereceived", ({ payload }) => record("received", payload));
  });

  await startDashboard(page, origin);
  await page.getByRole("button", { name: "Demo controls" }).click();
  await page.getByRole("button", { name: "Show friends’ phones" }).click();
  const talk = performance.now();
  await page.getByRole("button", { name: "Talk to Mara" }).click();

  const utterance = await until("the final tea transcript", () =>
    event(
      "sent",
      "voice.transcript",
      (message) =>
        message.role === "user" && /love a cup of te[ae]/i.test(message.text),
    ),
  );
  timings["Talk → final microphone transcript"] = Math.round(
    utterance.at - talk,
  );
  const ring = (name) =>
    event(
      "received",
      "escalation.phone",
      ({ alert }) => alert.firstName === name && alert.status === "ringing",
    );
  const annaAlert = await until("Anna's phone to ring", () => ring("Anna"));
  const anna = page.getByRole("article", { name: "Anna’s phone" });
  await anna.getByText("Ringing", { exact: true }).waitFor();
  await anna.getByText(/garage.*elevator/i).waitFor();
  timings["Transcript → Anna rings"] = Math.round(annaAlert.at - utterance.at);
  await page.getByRole("button", { name: "Mute", exact: true }).click();

  const momAlert = await until("Mom's phone to ring after Anna times out", () =>
    ring("Mom"),
  );
  timings["Anna → Mom rings"] = Math.round(momAlert.at - annaAlert.at);
  assert.ok(
    momAlert.at - annaAlert.at >= 14_850,
    "Next contact rang before the 15-second window",
  );
  await anna.getByText("No answer", { exact: true }).waitFor();
  const mom = page.getByRole("article", { name: "Mom’s phone" });
  await mom.getByText("Ringing", { exact: true }).waitFor();
  if (values.screenshots)
    await page.screenshot({
      path: fileURLToPath(new URL("docs/screenshots/friends-phones.png", root)),
      animations: "disabled",
    });

  const acknowledgedAt = performance.now();
  await mom.getByRole("button", { name: "Acknowledge" }).click();
  const notice = await until("the private confirmation to reach Mara", () =>
    event(
      "received",
      "escalation.notice",
      ({ notice }) =>
        notice.type === "covert" &&
        notice.text ===
          "[COVERT_ACTION contacts_alerted name=Mom status=acknowledged]",
    ),
  );
  await mom.getByText("Acknowledged", { exact: true }).waitFor();
  const words = /mom says hi/i;
  const spoken = await until("Mara to say Mom says hi", () => {
    const reply = event(
      "sent",
      "voice.transcript",
      (message) => message.role === "agent" && words.test(message.text),
    );
    return reply?.at >= notice.at ? reply : undefined;
  });
  timings["Acknowledge → covert transcript"] = Math.round(
    spoken.at - acknowledgedAt,
  );
  await page.locator('[data-role="agent"]').getByText(words).waitFor();

  await page.getByRole("button", { name: "End call" }).click();
  await page.getByRole("status").filter({ hasText: "Call ended" }).waitFor();
  await page.getByRole("button", { name: "Settings", exact: true }).click();
  const settings = page.getByRole("dialog", { name: "Settings" });
  await settings.getByRole("heading", { name: "Trusted contacts" }).waitFor();
  await settings.getByText("Ended on request", { exact: true }).click();
  await settings.getByText(/acknowledged · Mom · simulated/).waitFor();
  if (values.screenshots)
    await page.screenshot({
      path: fileURLToPath(new URL("docs/screenshots/settings.png", root)),
      animations: "disabled",
    });
  timings["Total browser test"] = Math.round(performance.now() - startedAt);
}

try {
  await run();
  console.log("Escalation E2E passed (Gemini)");
} catch (error) {
  console.error(`Escalation E2E failed: ${error.message}`);
  console.error(
    "Observed:",
    [
      ...new Set(
        records.map(
          ({ message }) =>
            `${message.type}${message.state ? `=${message.state}` : ""}${message.alert ? `=${message.alert.firstName}:${message.alert.status}` : ""}`,
        ),
      ),
    ].join(", "),
  );
  process.exitCode = 1;
} finally {
  if (Object.keys(timings).length) console.table(timings);
  await browser?.close();
  if (server?.exitCode === null && server.signalCode === null) {
    const exited = new Promise((resolve) => server.once("exit", resolve));
    server.kill("SIGTERM");
    await Promise.race([exited, sleep(1500)]);
    if (server.exitCode === null && server.signalCode === null) {
      server.kill("SIGKILL");
      await exited;
    }
  }
  await rm(directory, { recursive: true, force: true });
}
