import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { parseArgs, parseEnv } from "node:util";
import { chromium } from "playwright";
import { wave } from "../apps/server/dist/live/api.js";
import { bootGame, installMicrophone } from "./browser.mjs";

const { values } = parseArgs({
  options: {
    live: { type: "boolean", default: false },
    contact: { type: "boolean", default: false },
    "env-file": { type: "string" },
  },
});
const mode = values.live
  ? "live OpenAI"
  : "mock upstream, real Chromium WebRTC";
const root = new URL("../", import.meta.url);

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

async function until(description, check, timeout = 20_000) {
  const deadline = performance.now() + timeout;
  while (performance.now() < deadline) {
    const value = await check();
    if (value) return value;
    await sleep(50);
  }
  throw new Error(`Timed out waiting for ${description}.`);
}

function markerEntries(page) {
  return page.evaluate(() =>
    performance
      .getEntriesByType("mark")
      .filter(({ name }) => name.startsWith("gpt-live:"))
      .map(({ name, detail, startTime }) => ({ name, detail, startTime })),
  );
}

function toneWav(seconds) {
  const pcm = Buffer.alloc(Math.round(24_000 * seconds) * 2);
  for (let offset = 0; offset < pcm.length; offset += 2)
    pcm.writeInt16LE(
      Math.round(4000 * Math.sin((offset * Math.PI * 440) / 24_000)),
      offset,
    );
  return wave(pcm);
}

async function mock(page, origin) {
  const requests = [];
  await page.route("**/__gpt_live_test__", (route) =>
    route.fulfill({
      contentType: "text/html",
      body: "<!doctype html><title>GPT-Live WebRTC test</title>",
    }),
  );
  await page.route("**/api/voice/live", async (route) => {
    requests.push(route.request().postDataJSON());
    assert.equal(route.request().headers().authorization, undefined);
    const { sdp } = requests.at(-1);
    const answer = await page.evaluate(async (offer) => {
      const remote = new RTCPeerConnection();
      globalThis.mockPeer = remote;
      const audio = new AudioContext();
      await audio.resume();
      const output = audio.createMediaStreamDestination();
      remote.addTrack(output.stream.getAudioTracks()[0], output.stream);
      globalThis.mockTalk = (duration) => {
        const sound = audio.createOscillator();
        sound.connect(output);
        sound.start();
        sound.stop(audio.currentTime + duration / 1000);
        return new Promise((resolve) => {
          sound.onended = () => resolve();
        });
      };
      remote.addEventListener("datachannel", ({ channel }) => {
        globalThis.mockDataChannel = channel;
        channel.addEventListener("open", () =>
          channel.send(JSON.stringify({ type: "session.started" })),
        );
      });
      await remote.setRemoteDescription({ type: "offer", sdp: offer });
      await remote.setLocalDescription(await remote.createAnswer());
      if (remote.iceGatheringState !== "complete") {
        await new Promise((resolve) =>
          remote.addEventListener("icegatheringstatechange", function change() {
            if (remote.iceGatheringState === "complete") {
              remote.removeEventListener("icegatheringstatechange", change);
              resolve();
            }
          }),
        );
      }
      return remote.localDescription.sdp;
    }, sdp);
    await route.fulfill({ json: { sdp: answer } });
  });
  await page.route("**/api/voice/live/farewell", (route) =>
    route.fulfill({
      contentType: "audio/wav",
      body: toneWav(1.1),
    }),
  );
  await installMicrophone(page, ["stay-with-me"]);
  await page.goto(`${origin}/__gpt_live_test__`);
  await page.evaluate(async () => {
    const { GptLiveVoiceProvider } = await import(
      "/src/voice/GptLiveVoiceProvider.ts"
    );
    globalThis.liveEvents = [];
    globalThis.provider = new GptLiveVoiceProvider(crypto.randomUUID(), null);
    await globalThis.provider.connect({
      credentials: { provider: "gpt-live", dynamicVariables: {} },
      handleTool: () => {
        throw new Error("The frontend must not run GPT-Live tools.");
      },
      onEvent: (event) => globalThis.liveEvents.push(event),
    });
  });
  assert.equal(requests.length, 1);
  assert.deepEqual(Object.keys(requests[0]).sort(), ["clientId", "sdp"]);
  await page.waitForFunction(
    () => globalThis.mockPeer.connectionState === "connected",
  );
  assert.equal(
    await page.evaluate(() => globalThis.mockDataChannel.label),
    "oai-events",
  );
  await page.evaluate(() => globalThis.playMicFixture("stay-with-me"));
  await page.waitForFunction(async () =>
    [...(await globalThis.mockPeer.getStats()).values()].some(
      (report) =>
        report.type === "inbound-rtp" &&
        report.kind === "audio" &&
        report.packetsReceived > 0,
    ),
  );
  await page.evaluate(() => {
    globalThis.provider.noteTurnEnd("mock-turn");
    void globalThis
      .mockTalk(1300)
      .then(() => performance.mark("mock-remote-ended"));
  });
  await until("audible remote WebRTC playback", () =>
    page.evaluate(() => globalThis.liveEvents.at(-1)?.state === "speaking"),
  );
  await page.evaluate(async () => {
    await globalThis.provider.playFarewell();
    await globalThis.provider.end("safe_arrival");
    performance.mark("mock-transport-closed");
  });

  const marks = await markerEntries(page);
  const remoteEnded = await page.evaluate(
    () => performance.getEntriesByName("mock-remote-ended")[0]?.startTime,
  );
  const closed = await page.evaluate(
    () => performance.getEntriesByName("mock-transport-closed")[0]?.startTime,
  );
  const firstPlayed = marks.find(
    ({ name }) => name === "gpt-live:turn-to-first-playback",
  );
  const playing = marks.find(
    ({ name }) => name === "gpt-live:farewell-playing",
  );
  const drained = marks.find(
    ({ name }) => name === "gpt-live:farewell-drained",
  );
  assert.ok(
    firstPlayed && firstPlayed.detail.ms < 1500,
    "A marker must follow actual remote media playback",
  );
  assert.ok(
    playing && playing.startTime >= remoteEnded,
    "The farewell must wait for current WebRTC speech",
  );
  assert.ok(
    drained && drained.startTime <= closed && drained.detail.playbackMs >= 1000,
    "The browser must finish the whole clip before closing the transport",
  );
  return {
    result: "pass",
    mode,
    turnEndReceiptToFirstPlaybackMs: Math.round(firstPlayed.detail.ms),
    farewellPlaybackMs: Math.round(drained.detail.playbackMs),
    farewellRequestToDrainMs: Math.round(drained.detail.ms),
  };
}

async function live(page, origin, providerLog) {
  const app = [];
  const setup = [];
  const captions = [];
  await page.exposeFunction("recordLiveSetup", (entry) => setup.push(entry));
  await page.exposeFunction("recordLiveCaption", (delta) =>
    captions.push(delta),
  );
  await page.addInitScript(() => {
    const Peer = globalThis.RTCPeerConnection;
    globalThis.RTCPeerConnection = class extends Peer {
      constructor(...args) {
        super(...args);
        for (const [event, state] of [
          ["connectionstatechange", "connectionState"],
          ["iceconnectionstatechange", "iceConnectionState"],
        ]) {
          this.addEventListener(event, () =>
            globalThis.recordLiveSetup({ event, state: this[state] }),
          );
        }
        this.addEventListener("track", () =>
          globalThis.recordLiveSetup({ event: "track" }),
        );
      }

      createDataChannel(...args) {
        const channel = super.createDataChannel(...args);
        channel.addEventListener("open", () =>
          globalThis.recordLiveSetup({ event: "datachannel.open" }),
        );
        channel.addEventListener("message", ({ data }) => {
          try {
            const { type, delta } = JSON.parse(data);
            if (type === "session.started" || type === "session.closed")
              void globalThis.recordLiveSetup({ event: type });
            if (
              type === "session.output_transcript.delta" &&
              typeof delta === "string"
            )
              void globalThis.recordLiveCaption(delta);
          } catch {}
        });
        return channel;
      }
    };
  });
  page.on("response", (response) => {
    if (new URL(response.url()).pathname === "/api/voice/live")
      setup.push({ event: "signaling", status: response.status() });
  });
  page.on("websocket", (socket) => {
    if (new URL(socket.url()).pathname !== "/ws") return;
    socket.on("framereceived", ({ payload }) =>
      app.push(JSON.parse(payload.toString())),
    );
    socket.on("framesent", ({ payload }) => {
      const message = JSON.parse(payload.toString());
      if (message.type === "voice.state") app.push(message);
    });
  });
  function find(type, match = () => true) {
    const error = app.find(({ type }) => type === "voice.live_error");
    if (error) throw new Error(error.message);
    return app.find((event) => event.type === type && match(event));
  }
  const state = (name) => find("session.state", ({ state }) => name === state);
  const listening = () =>
    app.findLast(({ type }) => type === "voice.state")?.state === "listening";
  const clip = "company-would-be-wonderful";
  const ending = "made-it-good-night";
  const camera = "show-camera";
  const alertPhrase = "cookies-and-tea";
  // Keep the synthetic track producing frames while waiting for Mara.
  await installMicrophone(
    page,
    values.contact ? [clip, alertPhrase] : [clip, ending, camera],
    { keepAlive: true },
  );
  await bootGame(page, origin, until);
  await page.getByText("Stay seated until parking is complete.").waitFor();
  await page.evaluate(() => window.__nightCompanion.game.skipIntro());
  try {
    await until(
      "GPT-Live offer and audible WebRTC playback",
      () =>
        state("OFFERED") &&
        find("voice.state", ({ state }) => state === "speaking"),
      25_000,
    );
  } catch (error) {
    const states = app
      .filter(({ type }) => type === "voice.state")
      .map(({ state }) => state);
    throw new Error(
      `${error.message} Browser setup: ${JSON.stringify(setup)}. Voice states: ${states.join(", ")}.`,
    );
  }
  await until("Mara to finish the offer", listening);
  await until("the spoken offer to say that Mara can call your phone", () =>
    /\b(?:call|ring) (?:you on )?your (?:mobile )?phone\b/i.test(
      captions.join(""),
    ),
  );
  assert.doesNotMatch(captions.join(""), /<\/?say\b/i);
  await page.evaluate((name) => globalThis.playMicFixture(name), clip);
  await until("speech acceptance", () => state("COMPANION_CAR"));
  const exit = page.getByRole("button", { name: "Exit the car", exact: true });
  await exit.waitFor();
  const handoverCaptionStart = captions.length;
  await page.getByRole("button", { name: "Answer call" }).click();
  await until("phone pickup", () => state("COMPANION_PHONE"));
  await until("the ready-to-exit handover", () =>
    find(
      "session.event",
      ({ event, exitStatus }) =>
        event === "handover_to_phone" && exitStatus === "ready",
    ),
  );
  await until(
    "Mara's spoken introduction, exit cue, and lift directions",
    () => {
      const text = captions.slice(handoverCaptionStart).join("");
      return (
        /\bMara\b/i.test(text) &&
        /\b(?:step out|get out|exit|leave the car)\b/i.test(text) &&
        /\b(?:lift|elevator)\b/i.test(text)
      );
    },
  );
  assert.equal(await exit.getAttribute("aria-keyshortcuts"), "E");
  await exit.click();
  await page.waitForFunction(
    () => window.__nightCompanion.game.phase === "walking",
  );
  await exit.waitFor({ state: "hidden" });
  await until("Mara to finish the phone handover", listening);
  if (values.contact) {
    await page.evaluate((name) => globalThis.playMicFixture(name), alertPhrase);
    const ringing = await until("Anna to ring from the combined phrase", () =>
      find(
        "escalation.phone",
        ({ alert }) => alert.firstName === "Anna" && alert.status === "ringing",
      ),
    );
    await until("the same turn to flash the lights and sound the horn", () =>
      find(
        "vehicle.command",
        ({ actions }) =>
          actions.includes("flash_lights") && actions.includes("honk"),
      ),
    );
    const flat = page.getByRole("region", {
      name: /^Meanwhile at Anna’s flat/,
    });
    const answer = flat.getByRole("button", { name: /I’m on it/ });
    await answer.waitFor();
    const confirmation = /\bI was able to contact Anna\b/gi;
    assert.doesNotMatch(captions.join(""), confirmation);
    assert.equal(find("escalation.notice"), undefined);
    const ackAt = performance.now();
    const captionStart = captions.length;
    const messageStart = app.length;
    await answer.click();
    await until("the simulated acknowledgement", () =>
      find(
        "escalation.notice",
        ({ notice }) =>
          notice.acknowledgement.incidentId === ringing.alert.incidentId &&
          notice.acknowledgement.firstName === "Anna",
      ),
    );
    await until(
      "Mara's audible contact confirmation",
      () =>
        captions.slice(captionStart).join("").match(confirmation) &&
        app
          .slice(messageStart)
          .some(
            ({ type, state }) => type === "voice.state" && state === "speaking",
          ),
    );
    const confirmationMs = Math.round(performance.now() - ackAt);
    await until("Mara to finish the confirmation", listening);
    assert.equal(
      captions.slice(captionStart).join("").match(confirmation)?.length,
      1,
    );
    return {
      result: "pass",
      mode,
      scenario: "contact acknowledgement",
      confirmationMs,
    };
  }
  await page.evaluate((name) => globalThis.playMicFixture(name), camera);
  await until("the read-only camera tool", () =>
    providerLog().includes('tool="read_camera_observations" status="observed"'),
  );
  await until("managed Responses round trip", () =>
    /live\.delegation_end .*status="completed"/u.test(providerLog()),
  );
  const landmarkCaptionStart = captions.length;
  await page.evaluate(() => window.__nightCompanion.game.teleport(0, -16.6, 0));
  await until("the server's elevator observation", () =>
    find("scene.announce", ({ event }) => event.type === "landmark_reached"),
  );
  await until("Mara to ask about ending at the lift", () =>
    /\b(?:ready to (?:end|hang up)|(?:end|hang up) (?:the |our )?call)\b/i.test(
      captions.slice(landmarkCaptionStart).join(""),
    ),
  );
  await until("Mara to finish the lift cue", listening);
  await page.evaluate((name) => globalThis.playMicFixture(name), ending);
  await until("the verified arrival", () => state("ENDED_SAFE"));
  await until("the call to end after the farewell", () =>
    find(
      "voice.state",
      ({ state, reason }) => state === "ended" && reason === "safe_arrival",
    ),
  );
  const marks = await markerEntries(page);
  assert.ok(
    marks.some(({ name }) => name === "gpt-live:farewell-drained"),
    "Farewell playback did not reach its ended event.",
  );
  await page.getByText("Arrived safely", { exact: true }).waitFor();
  return {
    result: "pass",
    mode,
    measurements: marks.map(({ name, detail }) => ({ name, ...detail })),
    delegationTimings: providerLog()
      .split("\n")
      .filter((line) => /\blive\.delegation_end\b/u.test(line)),
  };
}

const envFile = resolve(
  values["env-file"] ?? fileURLToPath(new URL(".env", root)),
);
const fileEnv =
  values.live && existsSync(envFile)
    ? parseEnv(await readFile(envFile, "utf8"))
    : {};
const localKey = values.live
  ? (process.env.OPENAI_API_KEY || fileEnv.OPENAI_API_KEY)?.trim()
  : undefined;
if (values.live && !localKey) {
  console.error(
    JSON.stringify({
      result: "blocked",
      mode,
      reason:
        "OPENAI_API_KEY is absent from the process and selected env file.",
    }),
  );
  process.exitCode = 2;
} else {
  const directory = await mkdtemp(join(tmpdir(), "night-companion-live-"));
  let browser;
  let server;
  let log = "";
  try {
    const port = await getPort();
    const origin = `http://127.0.0.1:${port}`;
    const vite = fileURLToPath(
      new URL("apps/web/node_modules/.bin/vite", root),
    );
    const env = {
      ...process.env,
      PORT: String(port),
      VOICE_PROVIDER: "gpt-live",
      GPT_LIVE_ORIGIN: origin,
      OPENAI_API_KEY: localKey ?? "",
      OPENAI_ORGANIZATION_ID:
        process.env.OPENAI_ORGANIZATION_ID ?? fileEnv.OPENAI_ORGANIZATION_ID,
      OPENAI_PROJECT_ID:
        process.env.OPENAI_PROJECT_ID ?? fileEnv.OPENAI_PROJECT_ID,
      GEMINI_API_KEY: "",
      TELEGRAM_BOT_TOKEN: "",
    };
    server = values.live
      ? spawn(
          process.execPath,
          [fileURLToPath(new URL("apps/server/dist/index.js", root))],
          { cwd: directory, env: { ...env, NODE_ENV: "production" } },
        )
      : spawn(
          vite,
          ["--host", "127.0.0.1", "--port", String(port), "--strictPort"],
          { cwd: new URL("apps/web/", root), env },
        );
    server.stdout.on("data", (chunk) => {
      log += chunk.toString();
    });
    server.stderr.on("data", (chunk) => {
      log += chunk.toString();
    });
    await until(
      "the local test server",
      async () =>
        (
          await fetch(`${origin}${values.live ? "/api/health" : "/"}`).catch(
            () => undefined,
          )
        )?.ok,
    );
    browser = await chromium.launch({
      executablePath:
        !existsSync(chromium.executablePath()) &&
        existsSync("/usr/bin/chromium")
          ? "/usr/bin/chromium"
          : undefined,
      args: [
        "--autoplay-policy=no-user-gesture-required",
        "--use-gl=angle",
        "--enable-unsafe-swiftshader",
      ],
    });
    const page = await browser.newPage({
      viewport: { width: 960, height: 640 },
    });
    page.setDefaultTimeout(20_000);
    const result = values.live
      ? await live(page, origin, () => log)
      : await mock(page, origin);
    console.log(JSON.stringify(result, null, 2));
  } catch (error) {
    process.exitCode = 1;
    console.error(
      JSON.stringify({
        result: "fail",
        mode,
        reason: error instanceof Error ? error.message : String(error),
        trace: values.live
          ? log
              .split("\n")
              .filter((line) =>
                /\b(?:live\.(?:announcement_requested|announcement_accepted|provider_event_error|session_start_failed|session_attached|sideband_ready|first_reflected_input|first_generated_audio|delegation_start|delegation_end|lookup_requested|tool_result|transcript_final)|session\.state)\b/u.test(
                  line,
                ),
              )
              .slice(-20)
          : undefined,
      }),
    );
  } finally {
    await browser?.close();
    if (server && server.exitCode === null && server.signalCode === null) {
      const closed = new Promise((resolve) => server.once("exit", resolve));
      server.kill("SIGTERM");
      await closed;
    }
    await rm(directory, { recursive: true, force: true });
  }
}
