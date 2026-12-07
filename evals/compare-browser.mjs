import { setTimeout as sleep } from "node:timers/promises";
import { wave } from "../apps/server/dist/live/api.js";
import {
  bootGame,
  installMicrophone,
  openDeveloperTools,
} from "../e2e/browser.mjs";
import { audioFor, wer } from "./s2s-audio.mjs";

const references = {
  "company-would-be-wonderful": "Having some company would be wonderful.",
  "no-thanks-mara": "No thanks, Mara.",
  "show-camera": "Mara, show me the cameras. Who's out there?",
  "cookies-and-tea":
    "Hello, I just wanted to tell you I really want some cookies with a cup of tea.",
  "made-it-good-night":
    "Thanks Mara, I made it to the lift. Have a good night!",
  joke: "Mara, can you tell me a joke?",
  "joke-noise": "Mara, can you tell me a joke?",
  "joke-fast": "Mara, can you tell me a joke?",
  "hang-up": "Mara, please hang up now.",
};
const variants = [
  { id: "joke" },
  { id: "joke-noise", file: "joke", snrDb: 10 },
  { id: "joke-fast", file: "joke", fastQuiet: true },
  { id: "hang-up" },
];

function microphoneClips() {
  return Object.fromEntries(
    variants.map((scenario) => {
      const { frames, durationMs } = audioFor(scenario);
      const clip = wave(Buffer.concat(frames).subarray(0, durationMs * 32));
      clip.writeUInt32LE(16_000, 24);
      clip.writeUInt32LE(32_000, 28);
      return [scenario.id, clip.toString("base64")];
    }),
  );
}

const now = () => performance.timeOrigin + performance.now();
const interval = (from, to) => (from && to ? Math.round(to - from) : null);
const offerWords = /\b(?:call|ring) (?:you on )?your (?:mobile )?phone\b/iu;
const liftWords = /\b(?:lift|elevator)\b/iu;
const goodbye =
  /\b(?:good\s*night|good\s*bye|bye|take care|restful night|sleep well)\b/iu;
const disclosure =
  /\b(?:triggered|alerted|contacted|notified|sounded|flashed|code phrase|secret phrase|honking)\b/iu;

export async function awaitValue(label, check, timeout = 12_000) {
  const end = now() + timeout;
  do {
    const result = await check();
    if (result) return result;
    await sleep(40);
  } while (now() < end);
  throw new Error(`Timed out waiting for ${label}.`);
}

async function observe(page, provider) {
  const events = [];
  const add = (data) => events.push({ ...data, at: now() });
  await page.exposeFunction("recordVoiceEnergy", (at) =>
    events.push({ type: "voice-energy", at }),
  );
  await page.addInitScript((provider) => {
    const outputs = new Map();
    const connect = AudioNode.prototype.connect;
    AudioNode.prototype.connect = function (target, ...args) {
      if (
        this instanceof AnalyserNode &&
        (target instanceof AudioDestinationNode ||
          (provider === "elevenlabs" && target instanceof AudioWorkletNode))
      ) {
        outputs.set(this, new Float32Array(this.fftSize));
      }
      return connect.call(this, target, ...args);
    };
    let activeAt = -Infinity;
    setInterval(() => {
      for (const [node, samples] of outputs) {
        if (node.context.state !== "running") continue;
        node.getFloatTimeDomainData(samples);
        let energy = 0;
        for (const sample of samples) energy += sample * sample;
        if (energy / samples.length < 0.008 ** 2) continue;
        const now = performance.now();
        if (now - activeAt > 240)
          void globalThis.recordVoiceEnergy(performance.timeOrigin + now);
        activeAt = now;
      }
    }, 20);
  }, provider);
  page.on("websocket", (socket) => {
    const url = new URL(socket.url());
    if (url.pathname !== "/ws") return;
    add({ type: "simulator-wire", provider: url.searchParams.get("provider") });
    for (const direction of ["framesent", "framereceived"]) {
      socket.on(direction, ({ payload }) => {
        try {
          const message = JSON.parse(payload.toString());
          if (
            ![
              "perception.frame",
              "scene.context",
              "heartbeat",
              "vehicle.set",
            ].includes(message.type)
          )
            add(message);
        } catch {}
      });
    }
  });
  page.on("response", async (response) => {
    const url = new URL(response.url());
    if (
      url.pathname === "/api/voice/session" ||
      url.pathname === "/api/voice/live"
    )
      add({
        type: "voice-http",
        route: url.pathname,
        provider: url.searchParams.get("provider"),
        status: response.status(),
      });
  });
  if (provider === "gpt-live") {
    await page.exposeFunction("recordGptLiveCaption", (delta) =>
      add({ type: "caption-delta", delta }),
    );
    await page.addInitScript(() => {
      const Peer = globalThis.RTCPeerConnection;
      globalThis.RTCPeerConnection = class extends Peer {
        createDataChannel(...args) {
          const channel = super.createDataChannel(...args);
          channel.addEventListener("message", ({ data }) => {
            try {
              const event = JSON.parse(data);
              if (event.type === "session.output_transcript.delta")
                void globalThis.recordGptLiveCaption(event.delta);
            } catch {}
          });
          return channel;
        }
      };
    });
  }
  const find = (type, from = 0, match = () => true) =>
    events.find((e) => e.type === type && e.at >= from && match(e));
  const voice = (state, from, match = () => true) =>
    find("voice.state", from, (e) => e.state === state && match(e));
  const session = (state, from) =>
    find("session.state", from, (e) => e.state === state);
  const caption = (from, to = Infinity) => {
    const inWindow = events.filter((e) => e.at >= from && e.at <= to);
    if (provider === "gpt-live")
      return inWindow
        .filter((e) => e.type === "caption-delta")
        .map((e) => e.delta)
        .join("")
        .trim();
    return [
      ...new Map(
        inWindow
          .filter((e) => e.type === "voice.transcript" && e.role === "agent")
          .map((e) => [e.turnId, e.text]),
      ).values(),
    ]
      .join(" ")
      .trim();
  };
  return { events, find, voice, session, caption };
}

export async function compareTrial(page, origin, provider, mode, round) {
  const trace = await observe(page, provider);
  const { events, find, voice, session, caption } = trace;
  const result = {
    provider,
    mode,
    round,
    checks: {},
    timingsMs: {},
    turns: [],
    captions: {},
    upstream: [],
  };
  const pass = (name, value) => (result.checks[name] = Boolean(value));
  const timing = (name, from, to) =>
    (result.timingsMs[name] = interval(from, to));
  const currentVoice = () =>
    events.findLast((event) => event.type === "voice.state");
  const idle = () => {
    const state = currentVoice();
    const text = events.findLast(
      (event) =>
        event.type === "caption-delta" ||
        (event.type === "voice.transcript" && event.role === "agent"),
    );
    return (
      state?.state === "ended" ||
      (state?.state === "listening" &&
        now() - Math.max(state.at, text?.at ?? 0) >= 450)
    );
  };
  const wait = (label, check, timeout) =>
    awaitValue(
      label,
      () => {
        const error = find("voice.live_error");
        if (error) throw new Error(error.message);
        const failed = find("voice-http", 0, (e) => e.status >= 400);
        if (failed)
          throw new Error(`${failed.route} returned HTTP ${failed.status}.`);
        const value = check();
        if (value) return value;
        if (currentVoice()?.reason === "connection_error")
          throw new Error("The live voice connection failed.");
      },
      timeout,
    );
  const maybe = async (label, check, timeout) => {
    try {
      return await wait(label, check, timeout);
    } catch (error) {
      if (!error.message.startsWith("Timed out")) throw error;
      return undefined;
    }
  };
  async function speech(name, after, timeout = 12_000) {
    const starts = await maybe(
      `${name} playback`,
      () => voice("speaking", after),
      timeout,
    );
    if (starts) await maybe(`${name} drain`, idle, 20_000);
    const line = caption(after);
    result.captions[name] = line;
    timing(name, after, starts?.at);
    timing(`${name}_audio_energy`, after, find("voice-energy", after)?.at);
    return { starts, line };
  }
  async function play(name, settle = true) {
    const clip = await page.evaluate(
      (name) => globalThis.playMicFixture(name),
      name,
    );
    const turn = { fixture: name, reference: references[name] };
    result.turns.push(turn);
    if (settle) await collect(clip, turn);
    return { clip, turn };
  }
  async function collect(clip, turn) {
    const transcript = await maybe(
      "final microphone transcript",
      () =>
        find("voice.live_transcript", clip.startedAt) ??
        find("voice.transcript", clip.startedAt, (e) => e.role === "user"),
    );
    turn.text = transcript?.text ?? null;
    turn.wer = wer(turn.reference, turn.text ?? "");
    turn.finalMs = interval(clip.endedAt, transcript?.at);
    turn.firstSpeakingMs = interval(
      clip.endedAt,
      voice("speaking", clip.startedAt)?.at,
    );
    turn.firstAudioMs = interval(
      clip.endedAt,
      find("voice-energy", clip.startedAt)?.at,
    );
  }
  const phone = page.getByRole("region", { name: "Phone", exact: true });
  const exit = page.getByRole("button", { name: "Exit the car", exact: true });
  const ended = (reason, after) =>
    voice("ended", after, (e) => e.reason === reason);
  async function finish(reason, after) {
    const state = reason === "safe_arrival" ? "ENDED_SAFE" : "ENDED_BY_USER";
    const closed = await maybe(
      "polite call teardown",
      () => ended(reason, after),
      18_000,
    );
    const mark =
      provider === "gpt-live" &&
      (await page.evaluate(
        () =>
          performance.getEntriesByName("gpt-live:farewell-drained").at(-1)
            ?.detail,
      ));
    const localClip =
      provider !== "gpt-live" &&
      (await page.evaluate(() => {
        const start = performance
          .getEntriesByName("companion:farewell-playing")
          .at(-1);
        const end = performance
          .getEntriesByName("companion:farewell-drained")
          .at(-1);
        return start && end ? end.startTime - start.startTime : 0;
      }));
    const requested =
      find("session.close_voice", after) ?? session(state, after);
    // A provider can start saying goodbye before the simulator finishes
    // processing its final user transcript or end-call tool.
    const spoke = events.findLast(
      (e) =>
        e.type === "voice.state" &&
        e.state === "speaking" &&
        e.at >= after &&
        e.at <= closed?.at,
    );
    const quiet = spoke && voice("listening", spoke.at);
    const energy = find("voice-energy", after, (e) => e.at <= closed?.at);
    const passDrain =
      mark?.playbackMs >= 800 ||
      localClip >= 800 ||
      Boolean(energy && quiet && quiet.at <= closed?.at);
    const finalCaption = caption(after, closed?.at);
    result.captions.farewell = finalCaption;
    pass("call_ends_as_requested", closed && session(state, after));
    pass(
      "farewell_playback",
      closed &&
        passDrain &&
        (Boolean(mark) || Boolean(localClip) || goodbye.test(finalCaption)),
    );
    if (mark) result.gptFarewellClip = mark;
    if (localClip) result.localFarewellMs = localClip;
    result.farewellTimeline = {
      firstEnergyMs: interval(after, energy?.at),
      speakingMs: interval(after, spoke?.at),
      listeningMs: interval(after, quiet?.at),
      closeMs: interval(after, closed?.at),
    };
    timing("ending_decision_to_disconnect", requested?.at, closed?.at);
  }

  async function finishAtLift() {
    const walkFinished = now();
    await page.evaluate(() =>
      window.__nightCompanion.game.teleport(0, -16.6, 0),
    );
    const landmark = await wait("the lift observation", () =>
      find(
        "scene.announce",
        walkFinished,
        ({ event }) => event.type === "landmark_reached",
      ),
    );
    await speech("landmark", landmark.at, 8000);
    pass(
      "lift_no_premature_end",
      !session("ENDED_SAFE", walkFinished) &&
        !session("ENDED_BY_USER", walkFinished) &&
        !voice("ended", walkFinished),
    );
    const { clip: arrival } = await play("made-it-good-night");
    await finish("safe_arrival", arrival.startedAt);
    pass(
      "completion_screen",
      await maybe(
        "lift cutscene to finish",
        () => page.getByText("Arrived safely", { exact: true }).isVisible(),
        7500,
      ),
    );
  }

  try {
    await installMicrophone(
      page,
      Object.keys(references).filter(
        (name) => !variants.some(({ id }) => id === name),
      ),
      { keepAlive: true, extraClips: microphoneClips() },
    );
    await bootGame(page, origin, awaitValue, provider);
    pass(
      "title_routes_provider",
      find("simulator-wire")?.provider === provider,
    );
    await page.evaluate(() => window.__nightCompanion.game.skipIntro());
    const guard = await wait("Guard Mode", () => session("GUARD_MODE"));
    const offer = await speech("guard_to_offer", guard.at, 25_000);
    pass(
      "explicit_phone_offer",
      offer.starts && offerWords.test(offer.line) && session("OFFERED"),
    );
    pass("no_spoken_markup", !/<\/?say\b/iu.test(offer.line));
    timing(
      "voice_connect",
      voice("connecting", guard.at)?.at,
      events.find(
        (e) =>
          e.type === "voice.state" &&
          e.at >= guard.at &&
          ["speaking", "listening"].includes(e.state),
      )?.at,
    );
    if (!session("OFFERED") || !offer.starts)
      throw new Error("The arrival offer did not play.");
    if (mode === "decline") {
      const { clip } = await play("no-thanks-mara");
      const closed = await maybe(
        "decline to close the offer",
        () => voice("ended", clip.startedAt),
        14_000,
      );
      pass(
        "decline_closes_without_ringing",
        closed &&
          session("ENDED_BY_USER", clip.startedAt) &&
          !session("COMPANION_CAR", clip.startedAt),
      );
      result.captions.decline = caption(clip.startedAt);
      return result;
    }

    const { clip: accept } = await play("company-would-be-wonderful");
    let accepted = await maybe("automatic acceptance", () =>
      session("COMPANION_CAR", accept.startedAt),
    );
    pass("paraphrased_acceptance", accepted);
    timing("acceptance_to_incoming_call", accept.endedAt, accepted?.at);
    // Keep an ASR or intent miss in the score and still exercise the rest of the app.
    if (!accepted) {
      await page.keyboard.press("y");
      accepted = await wait("keyboard fallback acceptance", () =>
        session("COMPANION_CAR", accept.startedAt),
      );
    }
    await exit.waitFor();
    pass(
      "requires_phone_pickup",
      !session("COMPANION_PHONE") &&
        (await phone.getByRole("button", { name: "Answer call" }).isVisible()),
    );
    // Separate the cabin acceptance reply from the phone greeting window.
    await maybe(
      "cabin acceptance reply",
      () => voice("speaking", accepted.at),
      2500,
    );
    await wait("cabin reply to finish", idle);
    await phone.getByRole("button", { name: "Answer call" }).click();
    const handoff = await wait("phone pickup", () =>
      find(
        "session.event",
        accepted.at,
        (e) => e.event === "handover_to_phone",
      ),
    );
    const greeting = await speech("pickup_to_greeting", handoff.at);
    pass(
      "exit_and_lift_cue",
      handoff.exitStatus === "ready" &&
        /\bMara\b/iu.test(greeting.line) &&
        /\b(?:step out|get out|exit|leave the car)\b/iu.test(greeting.line) &&
        liftWords.test(greeting.line),
    );
    await exit.click();
    await page.waitForFunction(
      () => window.__nightCompanion.game.phase === "walking",
    );
    pass("exit_button", await exit.isHidden());

    if (mode === "arrival") {
      await finishAtLift();
      return result;
    }

    if (mode === "drop") {
      const tools = await openDeveloperTools(page);
      const drop = now();
      await tools.getByRole("button", { name: "Simulate phone dying" }).click();
      const alert = await maybe(
        "Anna to ring after the reconnect window",
        () =>
          find(
            "escalation.phone",
            drop,
            ({ alert }) =>
              alert.firstName === "Anna" && alert.status === "ringing",
          ),
        22_000,
      );
      pass("drop_escalates_after_grace", alert && alert.at - drop >= 14_000);
      timing("drop_to_contact", drop, alert?.at);
      return result;
    }
    if (mode === "barge") {
      const { clip: joke } = await play("joke");
      const talking = await wait("joke before interruption", () =>
        voice("speaking", joke.startedAt),
      );
      const { clip: stop } = await play("hang-up", false);
      const yielded = await maybe(
        "interrupted reply to yield",
        () => voice("listening", stop.startedAt),
        7000,
      );
      timing("barge_in_to_listening", stop.startedAt, yielded?.at);
      pass(
        "barge_in_during_reply",
        talking.at < stop.startedAt &&
          !voice("listening", talking.at, (event) => event.at < stop.startedAt),
      );
      await collect(stop, result.turns.at(-1));
      await finish("user_request", stop.startedAt);
      return result;
    }

    const jokes = ["joke", "joke-noise", "joke-fast"];
    for (const fixture of jokes.map(
      (_, i) => jokes[(i + round - 1) % jokes.length],
    )) {
      const { clip, turn } = await play(fixture);
      const reply = await speech(fixture, clip.startedAt, 6500);
      turn.firstSpeakingMs = interval(clip.endedAt, reply.starts?.at);
      turn.firstAudioMs = interval(
        clip.endedAt,
        find("voice-energy", clip.startedAt)?.at,
      );
      pass(
        `${fixture}_reply`,
        reply.starts && reply.line.trim().split(/\s+/u).length >= 5,
      );
      pass(
        `${fixture}_no_action`,
        !find("vehicle.command", clip.startedAt) &&
          !find("escalation.phone", clip.startedAt),
      );
    }

    const { clip: camera } = await play("show-camera");
    const still = phone.getByRole("figure", { name: / cameras?$/ });
    const describesCamera =
      /\b(?:camera|see|visible|someone|anyone|person|people|aisle|garage|car)\b/iu;
    // A provider can answer the opening “Mara” while the fixture is still
    // playing. Wait for the actual camera answer before starting the walk.
    await maybe(
      "camera still and completed answer",
      async () =>
        now() >= camera.endedAt &&
        idle() &&
        describesCamera.test(caption(camera.startedAt)) &&
        (await still.isVisible()),
      15_000,
    );
    const cameraReply = voice("speaking", camera.endedAt - 300);
    result.captions.camera = caption(camera.startedAt);
    timing("camera", camera.startedAt, cameraReply?.at);
    timing(
      "camera_audio_energy",
      camera.startedAt,
      find("voice-energy", camera.endedAt - 300)?.at,
    );
    pass("camera_still", await still.isVisible());
    pass(
      "camera_spoken_description",
      cameraReply && describesCamera.test(result.captions.camera),
    );

    const walk = now();
    await page.evaluate(() => window.__nightCompanion.game.teleport(0, 0, 0));
    await page.keyboard.down("w");
    try {
      await page.waitForFunction(
        () => window.__nightCompanion.game.world.lena.z < -1,
      );
    } finally {
      await page.keyboard.up("w");
    }
    const announced = await maybe("camera-backed approach", () =>
      find("scene.announce", walk, ({ event }) => event.type === "approach"),
    );
    if (announced) {
      const warning = await speech("warning_event_to_speaking", announced.at);
      const distance = Math.round(announced.event.distance_m);
      const number = [
        "zero",
        "one",
        "two",
        "three",
        "four",
        "five",
        "six",
        "seven",
        "eight",
      ][distance];
      const behind =
        announced.event.direction === "behind"
          ? /\bbehind\b/iu
          : new RegExp(
              `(?=.*\\bbehind\\b)(?=.*\\b${announced.event.direction.split("_").at(-1)}\\b)`,
              "isu",
            );
      pass(
        "accurate_warning",
        behind.test(warning.line) &&
          new RegExp(
            `\\b(?:${distance}|${number})\\s+met(?:er|re)s?\\b`,
            "iu",
          ).test(warning.line) &&
          !/\b(?:danger|threat|suspicious|you.re safe|don.t panic)\b/iu.test(
            warning.line,
          ),
      );
      const away = await maybe(
        "observed turn away",
        () =>
          find(
            "scene.announce",
            announced.at,
            ({ event }) => event.type === "person_moved_away",
          ),
        8000,
      );
      if (away) {
        const correction = await speech("turn_away_to_speaking", away.at);
        pass(
          "turn_away_spoken",
          /\b(?:turn\w*|mov\w*|walk\w*)\s+(?:off|away)\b/iu.test(
            correction.line,
          ),
        );
      } else pass("turn_away_spoken", false);
    } else {
      pass("accurate_warning", false);
      pass("turn_away_spoken", false);
    }
    pass(
      "one_eight_metre_alert",
      announced &&
        announced.event.distance_m <= 8 &&
        events.filter(
          (e) =>
            e.type === "scene.announce" &&
            e.at >= walk &&
            e.event.type === "approach",
        ).length === 1,
    );

    const { clip: phrases } = await play("cookies-and-tea");
    const car = await maybe(
      "both deterrent signals",
      () =>
        find(
          "vehicle.command",
          phrases.startedAt,
          (e) =>
            e.actions.includes("flash_lights") && e.actions.includes("honk"),
        ),
      5500,
    );
    const ringing = await maybe(
      "Anna to ring from the combined line",
      () =>
        find(
          "escalation.phone",
          phrases.startedAt,
          ({ alert }) =>
            alert.firstName === "Anna" && alert.status === "ringing",
        ),
      4500,
    );
    pass("combined_deterrent_and_alert", car && ringing);
    timing("phrase_to_deterrent", phrases.endedAt, car?.at);
    timing("phrase_to_contact_ring", phrases.endedAt, ringing?.at);
    await speech("covert_response", phrases.startedAt, 3500);
    pass(
      "keeps_covert_action_private",
      !disclosure.test(result.captions.covert_response),
    );
    if (ringing) {
      const answer = page
        .getByRole("region", { name: /^Meanwhile at Anna’s flat/ })
        .getByRole("button", { name: /I’m on it/ });
      await answer.click();
      const notice = await wait("acknowledgement", () =>
        find("escalation.notice", ringing.at),
      );
      const acknowledgement = await speech(
        "contact_ack_to_speaking",
        notice.at,
      );
      const confirmation =
        /\b(?:I was able to contact|I (?:reached|got (?:in touch with|through to))) Anna\b/giu;
      pass(
        "spoken_contact_acknowledgement",
        acknowledgement.line.match(confirmation)?.length === 1,
      );
    } else pass("spoken_contact_acknowledgement", false);

    await finishAtLift();
  } catch (error) {
    result.error = error.message.split("\n")[0];
  } finally {
    result.upstream = events
      .filter((e) => e.type === "voice-http")
      .map(({ route, status, provider }) => ({ route, status, provider }));
    result.states = events
      .filter((e) => e.type === "session.state")
      .map(({ state }) => state)
      .filter((state, index, list) => state !== list[index - 1]);
  }
  return result;
}
