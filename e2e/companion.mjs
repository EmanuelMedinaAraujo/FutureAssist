import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { chromium } from "playwright";
import {
  bootGame,
  installMicrophone,
  openDeveloperTools,
  openPause,
} from "./browser.mjs";

const { values } = parseArgs({
  options: {
    "env-file": { type: "string" },
    origin: { type: "string" },
    screenshots: { type: "boolean" },
    mode: { type: "string", default: "companion" },
  },
});
const mode = values.mode;
const suite = {
  companion: "Companion",
  escalation: "Escalation",
  drop: "Drop",
  phrases: "Secret phrase",
  decline: "Offer decline",
}[mode];
assert.ok(suite, "Use --mode companion, escalation, drop, phrases or decline.");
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
    if (server && (server.exitCode !== null || server.signalCode !== null))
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
      if (message?.realtimeInput?.video?.mimeType === "image/jpeg")
        record("image sent to Mara", message.realtimeInput.video.data.length);
    });
    socket.on("framereceived", ({ payload }) => {
      const message = decode(payload);
      for (const call of message?.toolCall?.functionCalls ?? [])
        record("tool call", call.name);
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
  // Providers can commit a transcript in pieces. Match the complete spoken line.
  const transcript = await until(`${label} transcript`, () => {
    const said = records.filter(
      (entry) =>
        entry.kind === "app sent" &&
        entry.at >= announcement.at &&
        entry.data.type === "voice.transcript" &&
        entry.data.role === "agent",
    );
    return words.test(said.map((entry) => entry.data.text).join(" "))
      ? said.at(-1)
      : undefined;
  });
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
  const origin = values.origin
    ? new URL(values.origin).origin
    : `http://127.0.0.1:${await getPort()}`;
  if (!values.origin) {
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
          PORT: new URL(origin).port,
        },
        stdio: "ignore",
      },
    );
  }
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
  const page = await browser.newPage({
    viewport: values.screenshots
      ? { width: 1540, height: 900 }
      : { width: 960, height: 640 },
  });
  page.setDefaultTimeout(7500);
  page.on("websocket", (socket) => observeSocket(socket, origin));
  page.on("response", (response) => {
    if (new URL(response.url()).pathname === "/api/voice/session") {
      record("session request", {
        status: response.status(),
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

      send(data) {
        if (data === '{"type":"simulation.drop"}')
          globalThis.dropRequestedAt = Date.now();
        return super.send(data);
      }
    };
  });
  const clips = {
    companion: ["show-camera", "made-it-good-night"],
    escalation: ["tea-with-that"],
    drop: [],
    phrases: ["cookies-and-tea"],
    decline: ["no-thanks-mara"],
  };
  const acceptance =
    mode === "companion" ? "company-would-be-wonderful" : "stay-with-me";
  await installMicrophone(
    page,
    mode === "decline" ? clips[mode] : [acceptance, ...clips[mode]],
  );
  await bootGame(page, origin, until, "gemini");

  const exit = page.getByRole("button", { name: "Exit the car", exact: true });
  await page.getByText("Stay seated until parking is complete.").waitFor();
  await exit.waitFor({ state: "hidden" });
  const skipAt = performance.now();
  await page.evaluate(() => window.__nightCompanion.game.skipIntro());
  const guard = await until("Guard Mode", () => state("GUARD_MODE"));
  const arrived = state("ARRIVED");
  const assessing = state("ASSESSING");
  assert.ok(
    arrived &&
      assessing &&
      arrived.at <= assessing.at &&
      assessing.at <= guard.at,
  );
  assert.ok(guard.data.guard.score >= guard.data.guard.threshold);
  measure("Skip intro → guard mode", skipAt, guard.at);
  const offer = await until("the arrival offer event", () => {
    const sentOffer = delivered('"type":"arrival_offer"', guard.at);
    if (sentOffer) return sentOffer;
    if (appSent("voice.state", (m) => m.state === "ended", guard.at)) {
      const response = event("session request", undefined, guard.at)?.data;
      const close = event("voice close", undefined, guard.at)?.data;
      if (response?.status === 429 || close?.limited)
        throw new Error("Gemini rate-limited the arrival offer.");
      throw new Error("Mara's voice connection ended before speaking.");
    }
  });
  measure("Guard mode → offer dispatched", guard.at, offer.at);
  await callSpeech(
    "Offer",
    offer,
    /(?:would you like|do you want|want me to|shall i|can i).*(?:compan(?:y|ion)|stay|walk|come)|(?:compan(?:y|ion)|stay|walk).*\?/i,
  );
  await until("the offered state", () => state("OFFERED"));
  await page.getByText(/Mara is offering to call you/i).waitFor();
  await page.getByText("Answer with the keyboard").waitFor();
  if (mode === "companion") await capture(page, "companion-guard");
  if (mode === "decline") return verifyDecline(page, guard);

  const yesAt = performance.now();
  await page.evaluate((name) => globalThis.playMicFixture(name), acceptance);
  await until("the final spoken acceptance", () =>
    appSent(
      "voice.transcript",
      (m) =>
        m.role === "user" &&
        m.final &&
        m.source === "microphone" &&
        (mode === "companion" ? /company.*wonderful/i : /stay with me/i).test(
          m.text,
        ),
      yesAt,
    ),
  );
  const accepted = await until("acceptance on the server", () =>
    state("COMPANION_CAR"),
  );
  measure("Yes audio starts → companion car", yesAt, accepted.at);
  // A yes makes Mara call Lena's phone; the call moves once she answers.
  const phone = page.getByRole("region", { name: "Phone", exact: true });
  await phone
    .getByRole("status")
    .filter({ hasText: /^Night Companion is calling$/ })
    .waitFor();
  await phone.getByRole("button", { name: "Answer call" }).waitFor();
  await page.getByText("Mara is calling your phone.").waitFor();
  await exit.waitFor();
  if (mode === "companion") await capture(page, "companion-incoming");
  const answerAt = performance.now();
  await page.keyboard.press("y");
  const handover = await until("phone handover", () =>
    state("COMPANION_PHONE"),
  );
  assert.equal(handover.data.sessionId, accepted.data.sessionId);
  await phone
    .getByRole("status")
    .filter({ hasText: /^On call$/ })
    .waitFor();
  measure("Answer → phone display active", answerAt);
  await phone.getByRole("button", { name: "Mute", exact: true }).waitFor();
  await phone.getByRole("button", { name: "End call" }).waitFor();
  await phone.getByText("Secret phrases", { exact: true }).waitFor();
  const sessionEvent = await until("Mara hearing that Lena picked up", () =>
    delivered("[SESSION handover_to_phone] exit_status=ready", handover.at),
  );
  measure("Answer → handover event delivered", answerAt, sessionEvent.at);
  // Picking up while parked gets a greeting, an exit cue and lift directions.
  if (mode === "companion")
    await callSpeech(
      "Pick-up",
      sessionEvent,
      /^(?=.*\bmara\b)(?=.*\b(?:step out|get out|exit|leave the car)\b)(?=.*\b(?:lift|elevator)\b)/is,
    );

  assert.equal(await exit.getAttribute("aria-keyshortcuts"), "E");
  await page.keyboard.press("e");
  const door = await until("the driver to exit", () =>
    appSent(
      "vehicle.set",
      (m) => m.patch.driverDoor === "open" && m.patch.interiorOccupancy === 0,
      accepted.at,
    ),
  );
  await until("the driver door to close", () =>
    appSent("vehicle.set", (m) => m.patch.driverDoor === "closed", door.at),
  );
  await page.waitForFunction(
    () => window.__nightCompanion.game.phase === "walking",
  );
  await exit.waitFor({ state: "hidden" });

  if (mode === "drop") return verifyDrop(page, handover);
  if (mode === "escalation") return verifyEscalation(page, handover);
  if (mode === "phrases") return verifyPhrases(page, yesAt);

  assert.equal(event("voice socket closed", undefined, door.at), undefined);

  await page.evaluate(() => window.__nightCompanion.game.teleport(0, 0, 0));
  await page.keyboard.down("w");
  try {
    await page.waitForFunction(
      () => window.__nightCompanion.game.world.lena.z < -1,
    );
  } finally {
    await page.keyboard.up("w");
  }
  const warning = await until(
    "the car cameras to report the stranger's approach",
    () => delivered('"type":"approach"', handover.at),
  );
  await callSpeech("Approach", warning, /^(?=.*met(?:re|er)s)(?=.*behind\b)/is);
  const approaches = () =>
    records.filter(
      ({ kind, data, at }) =>
        kind === "app received" &&
        at >= handover.at &&
        data.type === "scene.announce" &&
        data.event.type === "approach",
    );
  const approach = appReceived(
    "scene.announce",
    (m) => m.event.type === "approach",
    handover.at,
  );
  assert.equal(approach?.data.urgency, "high");
  assert.ok(approach.data.event.distance_m <= 8);
  measure(
    "Approach received → audio",
    approach.at,
    event("inbound audio", undefined, warning.at).at,
  );
  // The warning puts that camera's still, with the person marked, on the phone.
  await phone.getByRole("figure", { name: / cameras?$/ }).waitFor();
  await capture(page, "companion-phone");

  // Asked to show the cameras, Mara puts the still of the camera that sees
  // the nearest person on the phone and looks at it herself.
  const departure = await until("the observed turn away reaching Mara", () =>
    delivered('"type":"person_moved_away"', warning.at),
  );
  await callSpeech("Turn away", departure, /turned|away|changed direction/i);
  assert.equal(approaches().length, 1, "One approach warning per person");
  for (const update of records.filter(
    ({ kind, data, at }) =>
      kind === "app event delivered to Mara" &&
      at >= warning.at &&
      at <= departure.at &&
      /"type":"(?:approach|person_moved_away)"/.test(data),
  )) {
    const lastState = records.findLast(
      ({ kind, data, at }) =>
        kind === "app sent" && data.type === "voice.state" && at <= update.at,
    );
    assert.equal(
      lastState?.data.state,
      "listening",
      "Send camera updates after playback drains",
    );
  }
  const cameraAt = performance.now();
  await page.evaluate(() => globalThis.playMicFixture("show-camera"));
  const asked = await until("Mara asking for a camera still", () =>
    event("tool call", (name) => name === "show_camera", cameraAt),
  );
  const image = await until("the still reaching Mara", () =>
    event("image sent to Mara", undefined, asked.at),
  );
  assert.ok(image.data > 3_000, "The camera still is too small");
  await phone.getByRole("figure", { name: / cameras?$/ }).waitFor();
  const described = await until("Mara describing the still", () =>
    appSent("voice.transcript", (m) => m.role === "agent", image.at),
  );
  await until("the description to finish", () =>
    appSent("voice.state", (m) => m.state === "listening", described.at),
  );
  console.log("Camera description:", described.data.text);
  measure("Camera question → still sent to Mara", cameraAt, image.at);
  await capture(page, "camera-still");
  // C opens the still full size; Esc closes it without opening the menu.
  await page.keyboard.press("c");
  const enlarged = page.getByRole("button", {
    name: "Close enlarged camera still",
  });
  await enlarged.waitFor();
  await capture(page, "camera-enlarged");
  await page.keyboard.press("Escape");
  await enlarged.waitFor({ state: "detached" });
  assert.equal(await page.getByRole("button", { name: "Resume" }).count(), 0);

  const history = phone.getByRole("list", { name: "Conversation history" });
  const size = await history.evaluate((el) => [
    el.clientHeight,
    el.scrollHeight,
  ]);
  assert.ok(
    size[0] >= 40 && size[1] > size[0],
    `Transcript viewport/content height: ${size}`,
  );
  await history.focus();
  await page.keyboard.press("Home");
  await page.waitForFunction(() => {
    const list = document.querySelector(".hud-phone-transcript");
    return (
      list &&
      list.clientHeight > 0 &&
      list.scrollHeight > list.clientHeight &&
      list.scrollTop === 0
    );
  });
  const firstLine = await history.locator("li").first().innerText();

  const liftAt = performance.now();
  await page.evaluate(() => window.__nightCompanion.game.teleport(0, -16.6, 0));
  await page.waitForFunction(() => window.__nightCompanion.game.arrived);
  await page.getByText(/You made it/).waitFor();
  const reached = await until(
    "the server to report the elevator landmark",
    () =>
      appReceived(
        "scene.announce",
        (m) =>
          m.event.type === "landmark_reached" &&
          m.event.landmark === "elevator",
        liftAt,
      ),
  );
  const landmark = await until("the elevator landmark reaching Mara", () =>
    delivered('"type":"landmark_reached"', reached.at),
  );
  await callSpeech("Landmark", landmark, /\b(?:elevator|lift)\b/i);
  assert.equal(state("ENDED_SAFE"), undefined);
  assert.equal(state("ENDED_BY_USER"), undefined);

  assert.equal(await history.locator("li").first().innerText(), firstLine);
  assert.equal(await history.evaluate((el) => el.scrollTop), 0);
  assert.ok(
    (await history.locator("li").count()) > 6,
    "Keep the whole conversation",
  );
  await history.focus();
  await page.keyboard.press("End");
  await page.waitForFunction(() => {
    const list = document.querySelector(".hud-phone-transcript");
    return list && list.scrollHeight - list.clientHeight - list.scrollTop < 4;
  });

  const elevatorAt = performance.now();
  // Said in her own words, not the saved arrival phrase.
  await page.evaluate(() => globalThis.playMicFixture("made-it-good-night"));
  await until("the final spoken safe-arrival phrase", () =>
    appSent(
      "voice.transcript",
      (m) =>
        m.role === "user" &&
        m.final &&
        m.source === "microphone" &&
        /made it|good night/i.test(m.text),
      elevatorAt,
    ),
  );
  const ended = await until("safe-arrival state", () => state("ENDED_SAFE"));
  assert.equal(ended.data.sessionId, handover.data.sessionId);
  await page.waitForFunction(() => {
    const onset = performance.getEntriesByName("companion:farewell-playing");
    const drained = performance.getEntriesByName("companion:farewell-drained");
    return (
      onset.length === 1 &&
      drained.length === 1 &&
      drained[0].startTime - onset[0].startTime >= 2000
    );
  });
  await until("clean voice teardown", () =>
    appSent(
      "voice.state",
      (m) => m.state === "ended" && m.reason === "safe_arrival",
      ended.at,
    ),
  );
  await phone
    .getByRole("status")
    .filter({ hasText: /^Arrived safely$/ })
    .waitFor();
  const mission = page.getByRole("dialog", { name: "Mission complete" });
  await mission.getByRole("heading", { name: "Arrived safely" }).waitFor();
  await mission.getByRole("button", { name: "Play again" }).waitFor();
  await mission.getByRole("button", { name: "Title screen" }).waitFor();
  measure("Arrival audio starts → ended safely", elevatorAt, ended.at);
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

async function verifyDecline(page, guard) {
  const started = performance.now();
  await page.evaluate(() => globalThis.playMicFixture("no-thanks-mara"));
  const decline = await until("the final spoken decline", () =>
    appSent(
      "voice.transcript",
      (m) => m.role === "user" && m.final && m.source === "microphone",
      started,
    ),
  );
  console.log(
    "Decline microphone transcript",
    JSON.stringify(decline.data.text),
  );
  assert.match(decline.data.text, /^no[, ]+thanks[, ]+mara[.!]?$/i);

  const ended = await until("the declined offer to end", () =>
    state("ENDED_BY_USER"),
  );
  assert.equal(ended.data.sessionId, guard.data.sessionId);
  await until("the server's close-after-reply request", () =>
    appReceived("session.close_voice", (m) => m.afterReply === true, ended.at),
  );
  await until("the browser ending the declined call", () =>
    appSent(
      "voice.state",
      (m) => m.state === "ended" && m.reason === "offer_declined",
      ended.at,
    ),
  );
  const closed = await until(
    "the voice transport to close after decline",
    () => event("voice socket closed", undefined, ended.at),
    5000,
  );
  measure("Decline audio starts → transcript", started, decline.at);
  measure("Decline transcript → ENDED_BY_USER", decline.at, ended.at);
  measure("ENDED_BY_USER → voice transport closed", ended.at, closed.at);

  await page
    .getByText(/Mara is offering to call you/i)
    .waitFor({ state: "hidden" });
  await page
    .getByRole("region", { name: "Phone", exact: true })
    .waitFor({ state: "hidden" });
  assert.equal(await page.getByRole("button", { name: "End call" }).count(), 0);
  assert.equal(state("COMPANION_CAR"), undefined);
  assert.equal(state("COMPANION_PHONE"), undefined);
  assert.equal(state("DROPPED"), undefined);
  assert.equal(
    records.filter(({ kind }) => kind === "voice socket opened").length,
    1,
  );
}

async function verifyPhrases(page, yesAt) {
  // Pause the stranger so we can attribute the next reply to this speech turn.
  const pause = await openPause(page);
  await callSpeech("Acceptance", { at: yesAt }, /\S/);
  const cookiesAt = performance.now();
  await page.evaluate(() => globalThis.playMicFixture("cookies-and-tea"));
  const cookies = await until("the final cookies transcript", () =>
    appSent(
      "voice.transcript",
      (m) =>
        m.role === "user" &&
        m.final &&
        m.source === "microphone" &&
        /want (?:some )?cookies.*tea/i.test(m.text),
      cookiesAt,
    ),
  );
  const signals = await until("the car to flash and honk together", () =>
    appReceived(
      "vehicle.signals",
      (m) => m.signals.flashing && m.signals.horn,
      cookies.at,
    ),
  );
  const annaAlert = await until("Anna ringing from the same transcript", () =>
    ring("Anna", cookies.at),
  );
  measure("Combined transcript → Anna rings", cookies.at, annaAlert.at);
  const covert = await until("the covert deterrent event reaching Mara", () =>
    delivered("[COVERT_ACTION deterrent_triggered]", signals.at),
  );
  const reply = await callSpeech("Cookies reply", { at: cookiesAt }, /\S/);
  const revealing =
    /\b(?:lights?|horn|honk\w*|deterrent|trigger\w*|(?:secret|code) phrase)\b|really want some cookies/i;
  assert.doesNotMatch(reply.data.text, revealing);
  assert.equal(
    appReceived("voice.action_result", undefined, cookies.at),
    undefined,
  );
  measure("Cookies audio starts → transcript", cookiesAt, cookies.at);
  measure("Cookies transcript → flashing and horn", cookies.at, signals.at);
  measure("Vehicle signals → covert event delivered", signals.at, covert.at);
  await pause.getByRole("button", { name: "Resume" }).click();
  for (const label of ["Lights flashed", "Horn sounded"]) {
    await page
      .getByRole("status")
      .filter({ hasText: new RegExp(`^${label}$`) })
      .waitFor();
  }
  await capture(page, "secret-phrase");
}

async function showFriendPhones(page) {
  const pause = await openPause(page);
  await pause.getByRole("button", { name: "Friends’ phones" }).click();
}

const ring = (name, after) =>
  appReceived(
    "escalation.phone",
    ({ alert }) => alert.firstName === name && alert.status === "ringing",
    after,
  );

async function recordedEscalation(page, sessionId) {
  const response = await page.request.get(
    new URL("/api/settings", page.url()).href,
  );
  assert.ok(response.ok(), "Could not read the recorded escalation");
  const { sessions } = await response.json();
  const incident = sessions.find(({ id }) => id === sessionId)?.escalation;
  assert.ok(incident);
  return incident;
}

async function verifyDrop(page, handover) {
  const dev = await openDeveloperTools(page);
  const dropAt = performance.now();
  await dev.getByRole("button", { name: "Simulate phone dying" }).click();
  const dropped = await until("the dropped phone call", () => state("DROPPED"));
  assert.equal(dropped.data.sessionId, handover.data.sessionId);
  measure("Drop control → DROPPED", dropAt, dropped.at);
  const phone = page.getByRole("region", { name: "Phone", exact: true });
  await phone
    .getByRole("status")
    .filter({ hasText: /^Connection lost$/ })
    .waitFor();
  await until("the dropped voice transport to close", () =>
    event("voice socket closed", undefined, dropAt),
  );
  await page
    .getByRole("button", { name: "Close developer tools", exact: true })
    .click();
  const annaAlert = await until(
    "Anna to ring after the reconnect grace",
    () => ring("Anna", dropped.at),
    19_000,
  );
  measure("DROPPED → Anna rings", dropped.at, annaAlert.at);
  const escalating = state("ESCALATING");
  assert.equal(escalating?.data.sessionId, handover.data.sessionId);
  assert.ok(escalating.at <= annaAlert.at);
  assert.ok(annaAlert.data.alert.location?.label);
  // The screen splits: the player answers as Anna in her flat.
  const flat = page.getByRole("region", { name: /^Meanwhile at Anna’s flat/ });
  await flat.getByText(/You are Anna now/).waitFor();
  await flat
    .getByRole("article", { name: "Phone" })
    .getByRole("button", { name: /I’m on it/ })
    .waitFor();
  await capture(page, "friend-call");
  const ackAt = performance.now();
  await page.keyboard.press("f");
  const resolved = await until("the resolved escalation", () =>
    state("RESOLVED"),
  );
  assert.equal(resolved.data.sessionId, handover.data.sessionId);
  await flat
    .getByRole("status")
    .filter({ hasText: /^Anna is on it ✓$/ })
    .waitFor();
  // The split closes again after a moment.
  await flat.waitFor({ state: "detached", timeout: 7_500 });
  await phone
    .getByRole("status")
    .filter({ hasText: /^Contact reached you$/ })
    .waitFor();
  assert.equal(
    await page.getByRole("dialog", { name: "Mission complete" }).count(),
    0,
  );
  measure("Acknowledge → RESOLVED", ackAt, resolved.at);
  const incident = await recordedEscalation(page, handover.data.sessionId);
  assert.equal(incident.id, annaAlert.data.alert.incidentId);
  assert.equal(incident.reason, "connection_lost");
  const started = incident.timeline.find(({ event }) => event === "started");
  // Both clocks run on this host. Browser frame callbacks can arrive late.
  const requestedAt = await page.evaluate(() => globalThis.dropRequestedAt);
  assert.ok(
    started.at - requestedAt >= 14_990,
    "Anna rang before the reconnect grace",
  );
}

async function verifyEscalation(page, handover) {
  await showFriendPhones(page);
  const teaAt = performance.now();
  await page.evaluate(() => globalThis.playMicFixture("tea-with-that"));
  const tea = await until("the final tea transcript", () =>
    appSent(
      "voice.transcript",
      (m) =>
        m.role === "user" &&
        m.final &&
        m.source === "microphone" &&
        /like a cup of te[ae]/i.test(m.text),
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
  // The screen splits to Anna's flat while her phone rings.
  await page
    .getByRole("region", { name: /^Meanwhile at Anna’s flat/ })
    .waitFor();
  await page
    .getByRole("article", { name: "Anna’s phone" })
    .getByText("Ringing", { exact: true })
    .waitFor();

  const timedOut = await until(
    "Anna to time out",
    () =>
      appReceived(
        "escalation.phone",
        ({ alert }) =>
          alert.id === annaAlert.data.alert.id && alert.status === "timed_out",
        annaAlert.at,
      ),
    19_000,
  );
  const momAlert = await until("Mom ringing after Anna times out", () =>
    ring("Mom", timedOut.at),
  );
  assert.equal(momAlert.data.alert.incidentId, annaAlert.data.alert.incidentId);
  measure("Anna → Mom rings", annaAlert.at, momAlert.at);
  const anna = page.getByRole("article", { name: "Anna’s phone" });
  await anna.getByText("No answer", { exact: true }).waitFor();
  const mom = page.getByRole("article", { name: "Mom’s phone" });
  await mom.getByText("Ringing", { exact: true }).waitFor();
  // Mom is at home in Bonn, not in Anna's flat.
  await page
    .getByRole("region", { name: /^Meanwhile at Mom’s house/ })
    .waitFor();
  assert.equal(
    await page.locator('.friend-room[data-room="house"]').count(),
    1,
  );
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
  await callSpeech("Covert acknowledgement", sent, /\bable to contact mom\b/i);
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
  const incident = await recordedEscalation(page, handover.data.sessionId);
  assert.equal(incident.id, annaAlert.data.alert.incidentId);
  assert.equal(incident.reason, "code_phrase");
  const rang = incident.timeline.find(
    ({ event, contact }) => event === "ringing" && contact === "Anna",
  );
  const expired = incident.timeline.find(
    ({ event, contact }) => event === "timed_out" && contact === "Anna",
  );
  assert.ok(expired.at - rang.at >= 14_990, "Anna timed out early");

  await page.keyboard.press("Escape");
  await page
    .getByRole("region", { name: "Phone", exact: true })
    .getByRole("button", { name: "End call" })
    .click();
  await until("intentional voice teardown", () =>
    appSent(
      "voice.state",
      (m) => m.state === "ended" && m.reason === "user_request",
      ackAt,
    ),
  );
  const pause = await openPause(page);
  await pause.getByRole("button", { name: "Settings", exact: true }).click();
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
