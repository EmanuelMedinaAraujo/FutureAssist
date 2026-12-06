import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { chromium } from "playwright";
import { bootGame, installMicrophone, openDeveloperTools } from "./browser.mjs";

const { values } = parseArgs({
  options: {
    provider: { type: "string" },
    "env-file": { type: "string" },
    "hangup-key": { type: "boolean" },
  },
});
const provider = values.provider ?? process.env.VOICE_PROVIDER ?? "gemini";
if (provider !== "gemini" && provider !== "elevenlabs")
  throw new Error("Use --provider gemini or --provider elevenlabs.");

const root = new URL("../", import.meta.url);
const envFile = resolve(
  values["env-file"] ?? fileURLToPath(new URL(".env", root)),
);
const directory = await mkdtemp(join(tmpdir(), "night-companion-voice-e2e-"));
const startedAt = performance.now();
// Whole-run safety cap; per-step latencies are measured separately below.
const deadline = startedAt + 140_000;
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

function event(kind, match = () => true, after = 0) {
  return records.find(
    (item) => item.kind === kind && item.at >= after && match(item.data),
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
    socket.on("framesent", ({ payload }) => {
      const message = decode(payload);
      for (const turn of message?.clientContent?.turns ?? []) {
        for (const part of turn.parts ?? []) {
          if (part.text) record("injected turn", part.text);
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

async function observeWebRtc(page) {
  // ElevenLabs carries speech in RTP and injected turns in LiveKit data packets.
  await page.addInitScript(() => {
    const send = RTCDataChannel.prototype.send;
    RTCDataChannel.prototype.send = function (data) {
      const text =
        typeof data === "string"
          ? data
          : data instanceof ArrayBuffer || ArrayBuffer.isView(data)
            ? new TextDecoder().decode(data)
            : "";
      const injected = /\[(?:ACTION_RESULT|ANNOUNCE) [^\]]+\]/.exec(text)?.[0];
      if (injected) globalThis.observeVoice("injected turn", injected);
      return send.call(this, data);
    };

    const peers = new Set();
    const previousEnergy = new Map();
    const Peer = RTCPeerConnection;
    globalThis.RTCPeerConnection = class extends Peer {
      constructor(...args) {
        super(...args);
        peers.add(this);
      }
    };
    setInterval(async () => {
      for (const peer of peers) {
        if (peer.connectionState === "closed") {
          peers.delete(peer);
          globalThis.observeVoice("voice socket closed");
          continue;
        }
        try {
          const stats = await peer.getStats();
          for (const report of stats.values()) {
            if (report.type !== "inbound-rtp" || report.kind !== "audio")
              continue;
            const energy = report.totalAudioEnergy ?? 0;
            if (
              report.audioLevel > 0 ||
              energy > (previousEnergy.get(report.id) ?? 0)
            )
              globalThis.observeVoice("inbound audio");
            previousEnergy.set(report.id, energy);
          }
        } catch {
          // A peer may close while a stats request is in flight.
        }
      }
    }, 75);
  });
  await page.exposeFunction("observeVoice", record);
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
        VOICE_PROVIDER: provider,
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
    args: [
      "--autoplay-policy=no-user-gesture-required",
      // ANGLE's software renderer runs the 3D scene about four times faster
      // than the default headless GL, so clicks are not racing slow frames.
      "--use-gl=angle",
      "--enable-unsafe-swiftshader",
    ],
  });
  const page = await browser.newPage({ viewport: { width: 960, height: 640 } });
  page.setDefaultTimeout(5000);
  page.on("websocket", (socket) => observeSocket(socket, origin));
  if (provider === "elevenlabs") await observeWebRtc(page);

  await installMicrophone(page, ["flash-lights", "lights-on", "lights-off"]);
  await bootGame(page, origin, until);
  const skipAt = performance.now();
  await page.evaluate(() => window.__nightCompanion.game.skipIntro());
  const sent = (type, match, after) =>
    event("app sent", (m) => m.type === type && (!match || match(m)), after);
  const received = (type, match, after) =>
    event(
      "app received",
      (m) => m.type === type && (!match || match(m)),
      after,
    );
  const guard = await until("Guard Mode to start the call", () =>
    received("session.state", (m) => m.state === "GUARD_MODE"),
  );
  measure("Skip intro → guard mode", skipAt, guard.at);
  const listening = await until("Mara to connect", () =>
    sent("voice.state", (m) => m.state === "listening", guard.at),
  );
  measure("Guard mode → listening", guard.at, listening.at);

  const offer = await until("the arrival offer sent to Mara", () =>
    event(
      "injected turn",
      (text) => text.startsWith("[ANNOUNCE urgency=low]"),
      listening.at,
    ),
  );
  const offerReply = await until("Mara's spoken offer", () =>
    sent(
      "voice.transcript",
      (m) => m.role === "agent" && Boolean(m.text.trim()),
      offer.at,
    ),
  );
  await until("the offer playback to finish", () =>
    sent("voice.state", (m) => m.state === "listening", offerReply.at),
  );
  await page.getByText(/Mara is offering to call you/i).waitFor();
  await page.keyboard.press("y");
  // Mara then calls the phone; Y picks up.
  const phone = page.getByRole("region", { name: "Phone", exact: true });
  await phone
    .getByRole("status")
    .filter({ hasText: /^Night Companion is calling$/ })
    .waitFor();
  await page.keyboard.press("y");
  await phone
    .getByRole("status")
    .filter({ hasText: /^On call$/ })
    .waitFor();

  const micStarted = performance.now();
  await page.evaluate(() => globalThis.playMicFixture("flash-lights"));
  const utterance = await until("the final microphone transcript", () =>
    sent(
      "voice.transcript",
      (m) =>
        m.role === "user" &&
        m.final === true &&
        m.source === "microphone" &&
        m.text
          .toLowerCase()
          .replace(/[^a-z]+/g, " ")
          .trim() === "mara please flash my lights",
      micStarted,
    ),
  );
  measure(
    "Flash audio starts → final microphone transcript",
    micStarted,
    utterance.at,
  );
  await page
    .locator(".hud-sub-user")
    .filter({ hasText: /flash my lights/i })
    .waitFor();

  const command = await until("the flash_lights command", () =>
    received(
      "vehicle.command",
      (m) => m.actions.length === 1 && m.actions[0] === "flash_lights",
      utterance.at,
    ),
  );
  measure("Transcript → flash command", utterance.at, command.at);
  const ack = await until("the browser's flash acknowledgment", () =>
    sent(
      "vehicle.result",
      (m) => m.id === command.data.id && m.status === "done",
    ),
  );
  measure("Flash command → browser acknowledgment", command.at, ack.at);
  await page
    .getByRole("status")
    .filter({ hasText: /^Lights flashed$/ })
    .waitFor();
  await until("the server's action result", () =>
    received(
      "voice.action_result",
      (m) => m.action === "flash_lights" && m.status === "done",
    ),
  );
  const actionResult = await until("the action result sent to Mara", () =>
    event(
      "injected turn",
      (text) => text === "[ACTION_RESULT action=flash_lights status=done]",
    ),
  );
  measure(
    "Browser acknowledgment → action result sent",
    ack.at,
    actionResult.at,
  );

  const actionSpeech = await until(
    "Mara's audible reply to the action result",
    () => event("inbound audio", undefined, actionResult.at),
  );
  const actionReply = await until("Mara's reply transcript", () =>
    sent(
      "voice.transcript",
      (m) => m.role === "agent" && Boolean(m.text.trim()),
      actionResult.at,
    ),
  );
  await page
    .locator(".hud-sub-agent")
    .filter({ hasText: actionReply.data.text })
    .waitFor();
  measure("Action result sent → reply audio", actionResult.at, actionSpeech.at);
  measure(
    "Action result sent → reply transcript",
    actionResult.at,
    actionReply.at,
  );

  // Headlights on, then off with a pronoun: "turn them off again".
  await until("Mara to finish the action reply", () =>
    sent("voice.state", (m) => m.state === "listening", actionReply.at),
  );
  for (const [fixture, action, on] of [
    ["lights-on", "headlights_on", true],
    ["lights-off", "headlights_off", false],
  ]) {
    const spokenAt = performance.now();
    await page.evaluate((name) => globalThis.playMicFixture(name), fixture);
    const lights = await until(`the ${action} command`, () =>
      received(
        "vehicle.command",
        (m) => m.actions.length === 1 && m.actions[0] === action,
        spokenAt,
      ),
    );
    await until(`the headlights to switch ${on ? "on" : "off"}`, () =>
      received(
        "vehicle.signals",
        (m) => m.signals.headlights === on,
        lights.at,
      ),
    );
    const confirmed = await until(`Mara confirming ${action}`, () =>
      sent(
        "voice.transcript",
        (m) => m.role === "agent" && Boolean(m.text.trim()),
        lights.at,
      ),
    );
    console.log(`${action}:`, confirmed.data.text);
    await until("Mara to finish the confirmation", () =>
      sent("voice.state", (m) => m.state === "listening", confirmed.at),
    );
  }

  // Warnings are about people behind her on foot: get out first.
  await page.keyboard.press("e");
  await page.waitForFunction(
    () => window.__nightCompanion.game.phase === "walking",
  );
  // Short of the arrow to the lift, so the scripted follower stays away.
  await page.evaluate(() => window.__nightCompanion.game.teleport(0, 1.5, 0));
  const dev = await openDeveloperTools(page);
  const announcementClicked = performance.now();
  await dev
    .getByRole("button", { name: /^Someone walks up behind you/ })
    .click();
  const announcement = await until("the medium approach sent to Mara", () =>
    event(
      "injected turn",
      (text) => text.startsWith("[ANNOUNCE urgency=medium]"),
      announcementClicked,
    ),
  );
  const warningAudio = await until("audible approach warning", () =>
    event("inbound audio", undefined, announcement.at),
  );
  // The spawned person is first seen somewhere between 16 and 10 metres away.
  const distance =
    /\b(?:1[0-6]|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen)[\s-]*met(?:re|er)s(?=\b|behind)/i;
  const warning = await until(
    "an approach reply that mentions the distance",
    () =>
      sent(
        "voice.transcript",
        (m) => m.role === "agent" && distance.test(m.text),
        announcement.at,
      ),
  );
  await page.locator(".hud-sub-agent").filter({ hasText: distance }).waitFor();
  measure(
    "Medium approach click → warning audio",
    announcementClicked,
    warningAudio.at,
  );
  measure(
    "Medium approach click → distance transcript",
    announcementClicked,
    warning.at,
  );

  await page.keyboard.press("Escape");
  const endClicked = performance.now();
  if (values["hangup-key"]) await page.keyboard.press("h");
  else await phone.getByRole("button", { name: "End call" }).click();
  await phone.waitFor({ state: "hidden" });
  await until("the server to see a clean hangup", () =>
    sent(
      "voice.state",
      (m) => m.state === "ended" && m.reason === "user_request",
      endClicked,
    ),
  );
  const closed = await until("the voice transport to close", () =>
    event("voice socket closed", undefined, endClicked),
  );
  measure("End call → transport closed", endClicked, closed.at);
  assert.equal(await page.getByRole("alert").count(), 0);
}

const cutoff = setTimeout(() => {
  server?.kill("SIGTERM");
  void browser?.close().catch(() => undefined);
}, deadline - performance.now());

try {
  await run();
  console.log(`Voice E2E passed (${provider})`);
} catch (error) {
  console.error(`Voice E2E failed (${provider}): ${error.message}`);
  const observed = records.flatMap(({ kind, data }) => {
    if (kind === "inbound audio" || data?.type === "heartbeat") return [];
    if (data?.type === "voice.state") return [`voice.state=${data.state}`];
    if (data?.type === "voice.transcript")
      return [`${data.role}: ${data.text}`];
    if (data?.type === "session.state") return [data.state];
    return [data?.type ?? kind];
  });
  console.error(
    "Observed:",
    [...new Set(observed)].join(", ") || "no call events",
  );
  process.exitCode = 1;
} finally {
  clearTimeout(cutoff);
  measure("Total browser test", startedAt);
  console.table(timings);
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
