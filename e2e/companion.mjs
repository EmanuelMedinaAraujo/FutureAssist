import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { chromium } from "playwright";

const { values } = parseArgs({
  options: {
    "env-file": { type: "string" },
    screenshots: { type: "boolean" },
    mode: { type: "string", default: "companion" },
  },
});
const mode = values.mode;
const suite = {
  companion: "Companion",
  escalation: "Escalation",
  drop: "Drop",
}[mode];
assert.ok(suite, "Use --mode companion, escalation or drop.");
const root = new URL("../", import.meta.url);
const directory = await mkdtemp(join(tmpdir(), "night-companion-e2e-"));
const envFile = resolve(
  values["env-file"] ?? fileURLToPath(new URL(".env", root)),
);
const screenshots = new URL("docs/screenshots/", root);
const startedAt = performance.now();
const deadline = startedAt + 110_000;
const records = [];
const timings = {};
let server;
let browser;

async function getPort() {
  const listener = createServer();
  await new Promise((resolve, reject) => {
    listener.once("error", reject);
    listener.listen(0, "127.0.0.1", resolve);
  });
  const { port } = listener.address();
  await new Promise((resolve) => listener.close(resolve));
  return port;
}

function record(kind, data) {
  records.push({ kind, at: performance.now(), data });
}

async function until(description, check, timeout = 16_000) {
  const phaseDeadline = Math.min(deadline, performance.now() + timeout);
  while (performance.now() < phaseDeadline) {
    const value = await check();
    if (value) return value;
    if (server.exitCode !== null || server.signalCode !== null)
      throw new Error("The production server exited.");
    await sleep(35);
  }
  throw new Error(`Timed out waiting for ${description}.`);
}

function event(kind, match = () => true, after = 0) {
  return records.find(
    (entry) => entry.kind === kind && entry.at >= after && match(entry.data),
  );
}

function measure(label, start, end = performance.now()) {
  timings[label] = Math.round(end - start);
}

function decode(payload) {
  try {
    return JSON.parse(
      Buffer.isBuffer(payload) ? payload.toString("utf8") : payload,
    );
  } catch {
    return undefined;
  }
}

function pcmHasEnergy(data) {
  const pcm = Buffer.from(data, "base64");
  for (let offset = 0; offset + 1 < pcm.length; offset += 2)
    if (Math.abs(pcm.readInt16LE(offset)) > 32) return true;
  return false;
}

function observeSocket(socket, origin) {
  const url = new URL(socket.url());
  if (url.origin === origin.replace(/^http/, "ws") && url.pathname === "/ws") {
    socket.on("framesent", ({ payload }) => {
      const message = decode(payload);
      if (message && message.type !== "perception.frame")
        record("app sent", message);
    });
    socket.on("framereceived", ({ payload }) => {
      const message = decode(payload);
      if (message) record("app received", message);
    });
  } else if (url.hostname === "generativelanguage.googleapis.com") {
    record("voice socket opened");
    socket.on("framesent", ({ payload }) => {
      const message = decode(payload);
      for (const turn of message?.clientContent?.turns ?? []) {
        for (const part of turn.parts ?? []) {
          if (part.text) record("app event delivered to Mara", part.text);
        }
      }
    });
    socket.on("framereceived", ({ payload }) => {
      const message = decode(payload);
      for (const part of message?.serverContent?.modelTurn?.parts ?? []) {
        const audio = part.inlineData;
        if (
          audio?.mimeType?.startsWith("audio/pcm") &&
          pcmHasEnergy(audio.data)
        )
          record("inbound audio");
      }
    });
    socket.on("close", () => record("voice socket closed"));
  }
}

async function installMicrophone(page) {
  const names = ["stay-with-me"];
  if (mode === "companion") names.push("at-the-elevator");
  if (mode === "escalation") names.push("tea-alert");
  const fixtures = Object.fromEntries(
    await Promise.all(
      names.map(async (name) => {
        const wav = await readFile(
          new URL(`fixtures/${name}.wav`, import.meta.url),
        );
        return [name, wav.toString("base64")];
      }),
    ),
  );
  // Chromium loops a --use-file-for-fake-audio-capture WAV. Use one silent
  // MediaStream and play each WAV once into it when the app is ready.
  await page.addInitScript((clips) => {
    let audio;
    let microphone;
    navigator.mediaDevices.getUserMedia = async () => {
      audio ??= new AudioContext();
      await audio.resume();
      microphone = audio.createMediaStreamDestination();
      return microphone.stream;
    };
    globalThis.playMicFixture = async (name) => {
      if (
        !microphone?.stream
          .getAudioTracks()
          .some((track) => track.readyState === "live")
      )
        throw new Error(
          "The voice provider is not capturing microphone audio.",
        );
      const wav = Uint8Array.from(atob(clips[name]), (byte) =>
        byte.charCodeAt(0),
      );
      const source = audio.createBufferSource();
      source.buffer = await audio.decodeAudioData(wav.buffer);
      source.connect(microphone);
      source.onended = () => source.disconnect();
      source.start();
    };
  }, fixtures);
}

const appSent = (type, match = () => true, after = 0) =>
  event(
    "app sent",
    (message) => message.type === type && match(message),
    after,
  );
const appReceived = (type, match = () => true, after = 0) =>
  event(
    "app received",
    (message) => message.type === type && match(message),
    after,
  );
const state = (name) => appReceived("session.state", (m) => m.state === name);
const delivered = (text, after = 0) =>
  event(
    "app event delivered to Mara",
    (actual) => actual.includes(text),
    after,
  );

async function callSpeech(label, announcement, words) {
  const speech = await until(`${label} audio`, () =>
    event("inbound audio", undefined, announcement.at),
  );
  const transcript = await until(`${label} transcript`, () =>
    appSent(
      "voice.transcript",
      (m) => m.role === "agent" && words.test(m.text),
      announcement.at,
    ),
  );
  await until(`${label} playback to finish`, () =>
    appSent("voice.state", (m) => m.state === "listening", transcript.at),
  );
  measure(`${label} event → audio`, announcement.at, speech.at);
  return transcript;
}

async function capture(page, name) {
  if (values.screenshots) {
    await mkdir(screenshots, { recursive: true });
    await page.screenshot({
      path: fileURLToPath(new URL(`${name}.png`, screenshots)),
      animations: "disabled",
    });
  }
}

async function run() {
  const port = await getPort();
  const origin = `http://127.0.0.1:${port}`;
  server = spawn(
    process.execPath,
    [
      `--env-file=${envFile}`,
      fileURLToPath(new URL("apps/server/dist/index.js", root)),
    ],
    {
      cwd: directory,
      env: {
        ...process.env,
        NODE_ENV: "production",
        VOICE_PROVIDER: "gemini",
        TELEGRAM_BOT_TOKEN: "",
        PORT: String(port),
      },
      stdio: "ignore",
    },
  );
  await until(
    "the production server to start",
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
    timeout: Math.max(1, deadline - performance.now()),
    args: ["--autoplay-policy=no-user-gesture-required"],
  });
  const page = await browser.newPage({
    viewport: { width: 1540, height: 900 },
  });
  page.setDefaultTimeout(7500);
  page.on("websocket", (socket) => observeSocket(socket, origin));
  page.on("response", (response) => {
    if (response.url() === `${origin}/api/voice/session`) {
      record("session request", {
        status: response.status(),
        retryAfter: response.headers()["retry-after"],
      });
    }
  });
  await page.exposeFunction("recordVoiceClose", (data) =>
    record("voice close", data),
  );
  await page.addInitScript(() => {
    const Socket = globalThis.WebSocket;
    globalThis.WebSocket = class extends Socket {
      constructor(url, protocols) {
        super(url, protocols);
        if (
          new URL(url, location.href).hostname ===
          "generativelanguage.googleapis.com"
        ) {
          this.addEventListener("close", ({ code, reason }) =>
            globalThis.recordVoiceClose({
              code,
              limited:
                code === 1013 ||
                /quota|rate.limit|resource.exhaust/i.test(reason),
            }),
          );
        }
      }
    };
  });
  await installMicrophone(page);
  await page.goto(origin);
  await page.getByRole("button", { name: "Allow microphone" }).click();
  const start = page.getByRole("button", { name: "Start", exact: true });
  await until("startup checks", async () => {
    const failed = page.locator(
      '.check-row[data-status="error"], .check-row[data-status="warn"]',
    );
    if (await failed.count())
      throw new Error(
        (await failed.first().locator(".check-hint").textContent()) ??
          "Startup check failed.",
      );
    return start.isEnabled();
  });
  await start.click();
  await page
    .getByRole("status")
    .filter({ hasText: /^Connected$/ })
    .waitFor();
  await page.getByRole("button", { name: "Demo controls" }).click();
  assert.equal(await page.getByLabel("Timeline").inputValue(), "S1");
  const scenarioStart = performance.now();
  await page.getByRole("button", { name: "Play", exact: true }).click();
  await page.getByRole("button", { name: "Close demo controls" }).click();

  const guard = await until("Guard Mode", () => state("GUARD_MODE"));
  assert.ok(guard.data.guard.score >= guard.data.guard.threshold);
  await page.getByRole("heading", { name: "Guard mode" }).waitFor();
  assert.equal(
    await page
      .getByRole("button", { name: "Top-down" })
      .getAttribute("aria-pressed"),
    "true",
  );
  measure("Play S1 → guard mode", scenarioStart, guard.at);
  let attemptAt = guard.at;
  let offer;
  for (let attempt = 0; attempt < 2; attempt++) {
    const result = await until("the arrival offer event", () => {
      const sentOffer = delivered('"type":"arrival_offer"', guard.at);
      if (sentOffer) return { sentOffer };
      const failure = appSent(
        "voice.state",
        (m) => m.state === "ended",
        attemptAt,
      );
      return failure && { failure };
    });
    if (result.sentOffer) {
      offer = result.sentOffer;
      break;
    }
    const tokenRequest = event("session request", undefined, attemptAt)?.data;
    const voiceClose = event("voice close", undefined, attemptAt)?.data;
    const limited = tokenRequest?.status === 429 || voiceClose?.limited;
    if (!limited || attempt > 0) {
      const alert = await page
        .getByRole("alert")
        .first()
        .textContent({ timeout: 500 })
        .catch(() => undefined);
      throw new Error(
        alert ?? "Mara's voice connection ended before speaking.",
      );
    }
    const retryAfter = tokenRequest?.retryAfter;
    const retryMs =
      retryAfter && /^\d+$/.test(retryAfter)
        ? Number(retryAfter) * 1000
        : retryAfter
          ? Date.parse(retryAfter) - Date.now()
          : 0;
    const delay = Math.max(8_000, retryMs || 0);
    if (deadline - performance.now() < delay + 30_000)
      throw new Error("Gemini's retry window exceeds the E2E deadline.");
    console.log("Gemini is rate-limited. Waiting before one retry.");
    await sleep(delay);
    attemptAt = performance.now();
    await page.getByRole("button", { name: "Talk to Mara" }).click();
  }
  assert.ok(offer);
  measure("Guard mode → offer dispatched", guard.at, offer.at);
  await callSpeech(
    "Offer",
    offer,
    /(?:would you like|do you want|want me to|shall i|can i).*(?:compan(?:y|ion)|stay|walk|come)|(?:compan(?:y|ion)|stay|walk).*\?/i,
  );
  await page.getByRole("button", { name: "Stay with me" }).waitFor();
  if (mode === "companion") await capture(page, "companion-guard");

  const yesAt = performance.now();
  await page.evaluate(() => globalThis.playMicFixture("stay-with-me"));
  await until("the final spoken acceptance", () =>
    appSent(
      "voice.transcript",
      (m) => m.role === "user" && /stay with me/i.test(m.text),
      yesAt,
    ),
  );
  const accepted = await until("acceptance on the server", () =>
    state("COMPANION_CAR"),
  );
  measure("Yes audio starts → companion car", yesAt, accepted.at);
  const door = await until("the scripted door opening", () =>
    appSent("vehicle.set", (m) => m.patch.driverDoor === "open", accepted.at),
  );
  const handover = await until("phone handover", () =>
    state("COMPANION_PHONE"),
  );
  assert.equal(handover.data.sessionId, accepted.data.sessionId);
  const phone = page.getByRole("region", { name: "Mara" });
  await phone.getByText("Active call", { exact: true }).waitFor();
  await phone.getByRole("button", { name: "I’m safe" }).waitFor();
  await page.getByText("Mara is with you on your phone").waitFor();
  measure("Door open → phone display active", door.at);
  const sessionEvent = await until("Mara receiving the handover", () =>
    delivered("[SESSION handover_to_phone]", handover.at),
  );
  measure("Door open → handover event delivered", door.at, sessionEvent.at);

  if (mode === "drop") return verifyDrop(page, handover);

  const warning = await until("the scripted approach event", () =>
    delivered('"type":"approach"', handover.at),
  );
  await callSpeech(
    "Approach",
    warning,
    /^(?=.*\bmet(?:re|er)s?\b)(?=.*\bbehind\b)(?=.*\bleft\b)/is,
  );
  if (mode === "escalation") return verifyEscalation(page, handover);
  await capture(page, "companion-phone");
  const landmark = await until("the elevator landmark", () =>
    delivered('"type":"landmark_reached"', handover.at),
  );
  await callSpeech("Landmark", landmark, /elevator/i);
  assert.equal(state("ENDED_SAFE"), undefined);
  assert.equal(state("ENDED_BY_USER"), undefined);

  const elevatorAt = performance.now();
  await page.evaluate(() => globalThis.playMicFixture("at-the-elevator"));
  await until("the final spoken safe-arrival phrase", () =>
    appSent(
      "voice.transcript",
      (m) => m.role === "user" && /at the elevator/i.test(m.text),
      elevatorAt,
    ),
  );
  await until("Mara's safe-arrival tool request", () =>
    appSent(
      "session.end",
      (m) => m.reason === "safe_arrival" && Boolean(m.id),
      elevatorAt,
    ),
  );
  const ended = await until("safe-arrival state", () => state("ENDED_SAFE"));
  assert.equal(ended.data.sessionId, handover.data.sessionId);
  await phone.getByText("Arrived safely").waitFor();
  measure("Arrival audio starts → ended safely", elevatorAt, ended.at);
  await until("clean voice teardown", () =>
    appSent(
      "voice.state",
      (m) => m.state === "ended" && m.reason === "safe_arrival",
      ended.at,
    ),
  );
  const closed = await until("voice transport closure", () =>
    event("voice socket closed", undefined, ended.at),
  );
  measure("Ended safely → voice transport closed", ended.at, closed.at);
  assert.equal(
    records.filter(
      ({ kind, at }) => kind === "voice socket opened" && at >= offer.at,
    ).length,
    0,
  );
  assert.equal(state("DROPPED"), undefined);
  assert.equal(await page.getByRole("alert").count(), 0);
  await capture(page, "companion-ended");
}

async function showFriendPhones(page) {
  await page.getByRole("button", { name: "Demo controls" }).click();
  await page.getByRole("button", { name: "Show friends’ phones" }).click();
}

const ring = (name, after) =>
  appReceived(
    "escalation.phone",
    ({ alert }) => alert.firstName === name && alert.status === "ringing",
    after,
  );

async function verifyDrop(page, handover) {
  await showFriendPhones(page);
  await page.getByRole("button", { name: "Demo controls" }).click();
  const dropAt = performance.now();
  await page.getByRole("button", { name: "Simulate phone dying" }).click();
  await page.getByRole("button", { name: "Close demo controls" }).click();
  const dropped = await until("the dropped phone call", () => state("DROPPED"));
  assert.equal(dropped.data.sessionId, handover.data.sessionId);
  measure("Drop control → DROPPED", dropAt, dropped.at);
  const annaAlert = await until(
    "Anna to ring after the reconnect grace",
    () => ring("Anna", dropped.at),
    19_000,
  );
  assert.ok(
    annaAlert.at - dropped.at >= 14_850,
    "Anna rang before the reconnect grace",
  );
  measure("DROPPED → Anna rings", dropped.at, annaAlert.at);
  const escalating = state("ESCALATING");
  assert.equal(escalating?.data.sessionId, handover.data.sessionId);
  assert.ok(escalating.at <= annaAlert.at);
  assert.ok(annaAlert.data.alert.location?.label);
  const anna = page.getByRole("article", { name: "Anna’s phone" });
  await anna.getByText("Ringing", { exact: true }).waitFor();
  const ackAt = performance.now();
  await anna.getByRole("button", { name: "Acknowledge" }).click();
  const resolved = await until("the resolved escalation", () =>
    state("RESOLVED"),
  );
  assert.equal(resolved.data.sessionId, handover.data.sessionId);
  await anna.getByText("Acknowledged", { exact: true }).waitFor();
  await page
    .getByRole("region", { name: "Mara" })
    .getByText("Follow-up complete")
    .waitFor();
  measure("Acknowledge → RESOLVED", ackAt, resolved.at);
}

async function verifyEscalation(page, handover) {
  await showFriendPhones(page);
  const teaAt = performance.now();
  await page.evaluate(() => globalThis.playMicFixture("tea-alert"));
  const tea = await until("the final tea transcript", () =>
    appSent(
      "voice.transcript",
      (m) => m.role === "user" && /love a cup of te[ae]/i.test(m.text),
      teaAt,
    ),
  );
  const escalating = await until("the escalation state", () =>
    state("ESCALATING"),
  );
  assert.equal(escalating.data.sessionId, handover.data.sessionId);
  const annaAlert = await until("Anna ringing first", () =>
    ring("Anna", tea.at),
  );
  assert.ok(escalating.at <= annaAlert.at);
  assert.ok(annaAlert.data.alert.location?.label);
  measure("Tea audio starts → transcript", teaAt, tea.at);
  measure("Transcript → Anna rings", tea.at, annaAlert.at);

  const momAlert = await until(
    "Mom ringing after Anna times out",
    () => ring("Mom", annaAlert.at),
    19_000,
  );
  assert.ok(
    momAlert.at - annaAlert.at >= 14_850,
    "Mom rang before the contact timeout",
  );
  measure("Anna → Mom rings", annaAlert.at, momAlert.at);
  const anna = page.getByRole("article", { name: "Anna’s phone" });
  await anna.getByText("No answer", { exact: true }).waitFor();
  const mom = page.getByRole("article", { name: "Mom’s phone" });
  await mom.getByText("Ringing", { exact: true }).waitFor();
  await capture(page, "friends-phones");

  const ackAt = performance.now();
  await mom.getByRole("button", { name: "Acknowledge" }).click();
  const resolved = await until("the resolved escalation", () =>
    state("RESOLVED"),
  );
  assert.equal(resolved.data.sessionId, handover.data.sessionId);
  const covert =
    "[COVERT_ACTION contacts_alerted name=Mom status=acknowledged]";
  const notice = await until("the server's covert confirmation", () =>
    appReceived(
      "escalation.notice",
      ({ notice }) => notice.type === "covert" && notice.text === covert,
      ackAt,
    ),
  );
  const sent = await until("the covert confirmation reaching Gemini", () =>
    delivered(covert, notice.at),
  );
  await callSpeech("Covert acknowledgement", sent, /mom says hi/i);
  await mom.getByText("Acknowledged", { exact: true }).waitFor();
  assert.equal(
    records.filter(
      ({ kind, at }) => kind === "voice socket opened" && at >= handover.at,
    ).length,
    0,
  );
  assert.equal(
    records.filter(
      ({ kind, data }) =>
        kind === "app event delivered to Mara" && data === covert,
    ).length,
    1,
  );
  measure("Acknowledge → RESOLVED", ackAt, resolved.at);
  measure("Acknowledge → covert event delivered", ackAt, sent.at);

  await page
    .getByRole("region", { name: "Mara" })
    .getByRole("button", { name: "End", exact: true })
    .click();
  await until("intentional voice teardown", () =>
    appSent(
      "voice.state",
      (m) => m.state === "ended" && m.reason === "user_request",
      ackAt,
    ),
  );
  await page.getByRole("button", { name: "Settings", exact: true }).click();
  const settings = page.getByRole("dialog", { name: "Settings" });
  await settings.getByRole("heading", { name: "Trusted contacts" }).waitFor();
  await settings.getByText("Contact acknowledged", { exact: true }).click();
  await settings.getByText(/acknowledged · Mom · simulated/).waitFor();
  await capture(page, "settings");
}

const cutoff = setTimeout(() => {
  server?.kill("SIGTERM");
  void browser?.close().catch(() => undefined);
}, deadline - performance.now());

try {
  await run();
  measure("Total browser test", startedAt);
  console.log(`${suite} E2E passed (Gemini)`);
} catch (error) {
  console.error(`${suite} E2E failed: ${error.message}`);
  const observed = records.flatMap(({ kind, data }) => {
    if (kind === "session request")
      return [`voice credentials HTTP ${data.status}`];
    if (kind === "voice close")
      return [`Gemini WebSocket closed with code ${data.code}`];
    if (data?.type === "session.state") return [data.state];
    if (data?.type === "escalation.phone")
      return [`${data.alert.firstName}: ${data.alert.status}`];
    if (data?.type === "voice.state") return [`voice:${data.state}`];
    if (data?.type === "voice.transcript")
      return [`${data.role}: ${data.text}`];
    if (kind === "app event delivered to Mara" && data.startsWith("[ANNOUNCE"))
      return [data];
    return [];
  });
  console.error(
    "Observed:",
    [...new Set(observed)].join("\n") || "no call events",
  );
  process.exitCode = 1;
} finally {
  clearTimeout(cutoff);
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
