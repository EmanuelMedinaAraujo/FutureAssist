import { randomUUID } from "node:crypto";
import {
  type AnnounceEvent,
  arrivalOfferLine,
  formatContext,
  type PhoneHandoverExitStatus,
  type ServerMessage,
  type VoiceState,
} from "@night-companion/shared";
import type WebSocket from "ws";
import { z } from "zod";
import type { LiveIntent } from "../companion-session.js";
import type { OpenAiCredentials } from "../openai-headers.js";
import type { PlaytestFields } from "../playtest-log.js";
import { openAiSocket, readEvent, sendEvent, verifyLiveIntent } from "./api.js";
import { createLiveDelegation } from "./delegation.js";
import {
  createLiveTurns,
  reconcileLiveIntent,
  type VerifiedTurn,
} from "./turns.js";

export type LivePeer = {
  close: () => void;
  state: (state: VoiceState) => void;
  notify: (message: ServerMessage) => void;
};

export type LiveOwner = {
  signal: AbortSignal;
  name: () => string;
  shouldOffer?: () => boolean;
  phoneExitStatus?: () => PhoneHandoverExitStatus;
  install: (peer: LivePeer) => void;
  error: (message: string) => void;
  log: (event: string, fields: PlaytestFields) => void;
  turnEnd: (id: string) => void;
  transcript: (
    turn: VerifiedTurn,
    interpret: (context: "arrival") => Promise<LiveIntent>,
  ) => void;
  observe: (
    event: AnnounceEvent,
    trackId?: string,
  ) => AnnounceEvent | undefined;
  camera: () => object;
};

const DEADLINE_MS = 15 * 60_000;
const NOTIFY_WINDOW_MS = 10_000;

function hasSpeechEnergy(delta: unknown) {
  if (typeof delta !== "string") return false;
  const pcm = Buffer.from(delta, "base64");
  let energy = 0;
  const samples = Math.floor(pcm.length / 2);
  for (let index = 0; index < samples; index++) {
    const sample = pcm.readInt16LE(index * 2);
    energy += sample * sample;
  }
  return samples > 0 && energy / samples > 100 * 100;
}

function announcement(event: AnnounceEvent) {
  switch (event.type) {
    case "arrival_offer":
      return `Say exactly: ${arrivalOfferLine}`;
    case "handover_to_phone":
      return "She picked up your call on her phone. Greet her briefly and give the direction to the elevator from the newest observation.";
    case "approach": {
      const direction = event.direction?.replaceAll("_", " ");
      const distance =
        event.distance_m === null
          ? ""
          : `, about ${Math.round(event.distance_m)} metres away`;
      return `Warn briefly and calmly. Someone is approaching${direction ? ` from ${direction}` : ""}${distance}. Describe only those observations and let her decide how to proceed.`;
    }
    case "person_moved_away":
      return event.firstNotice
        ? "Briefly say that someone was seen behind her and has turned away."
        : "Briefly update her that the person you warned her about is moving away.";
    case "silence_check_in":
      return "Ask briefly if she is still with you.";
    case "landmark_reached":
      return "She is at the elevator in the simulator. Ask her to tell you when she is ready to end the call.";
  }
}

const phoneExitCue = {
  ready: "Say she can step out now.",
  parking: "Say to stay seated until the car is parked, then step out.",
  outside: "She is already outside. Give lift directions only.",
} satisfies Record<PhoneHandoverExitStatus, string>;

export function createLiveNotices({
  announce,
  observe,
  phoneExitStatus,
}: {
  announce: (text: string) => void;
  observe: LiveOwner["observe"];
  phoneExitStatus?: LiveOwner["phoneExitStatus"];
}) {
  type Notice = {
    expiresAt: number;
    priority: number;
    key: string;
    text: () => string | undefined;
  };
  const notices = new Map<string, Notice>();
  let ready = false;
  let browserSpeaking = false;
  let userSpeaking = false;
  let lastGeneratedAt = -Infinity;
  let nextSendAt = -Infinity;
  let awaitingPlayback = false;
  let ending = false;
  let announcedRinging = false;
  const warned = new Set<string>();
  const acknowledged = new Set<string>();

  function flush() {
    const now = Date.now();
    for (const [key, notice] of notices)
      if (now > notice.expiresAt) notices.delete(key);
    if (
      !ready ||
      ending ||
      browserSpeaking ||
      userSpeaking ||
      now < nextSendAt ||
      now - lastGeneratedAt < 750
    )
      return;
    const queued = [...notices.values()].sort(
      (a, b) => b.priority - a.priority,
    );
    for (const notice of queued) {
      notices.delete(notice.key);
      const text = notice.text();
      if (!text) continue;
      announce(text);
      awaitingPlayback = true;
      nextSendAt = now + 6500;
      break;
    }
  }

  return {
    flush,
    generated() {
      lastGeneratedAt = Date.now();
    },
    speech(active: boolean) {
      userSpeaking = active;
      if (!active && !awaitingPlayback)
        nextSendAt = Math.max(nextSendAt, Date.now() + 250);
    },
    state(state: VoiceState) {
      ready = state === "listening" || state === "speaking";
      browserSpeaking = state === "speaking";
      if (browserSpeaking && awaitingPlayback) {
        awaitingPlayback = false;
        nextSendAt = Date.now() + 800;
      }
      flush();
    },
    notify(message: ServerMessage) {
      if (message.type === "session.close_voice") {
        ending = true;
        notices.clear();
        return;
      }
      if (ending) return;
      const expiresAt = Date.now() + NOTIFY_WINDOW_MS;
      if (message.type === "session.state") {
        const key = "phone_ringing";
        if (!message.ringing) notices.delete(key);
        else if (!announcedRinging && message.state === "COMPANION_CAR") {
          announcedRinging = true;
          notices.set(key, {
            key,
            expiresAt,
            priority: 1,
            text: () => "Say only: Calling your phone now.",
          });
        }
      }
      if (message.type === "scene.announce") {
        const { event, trackId } = message;
        const key = `${event.type}:${trackId ?? ""}`;
        const firstNotice =
          event.type === "person_moved_away" && trackId
            ? notices.delete(`approach:${trackId}`) && !warned.has(trackId)
            : false;
        notices.set(key, {
          key,
          expiresAt,
          priority: event.type === "approach" ? 3 : 1,
          text() {
            if (
              event.type === "person_moved_away" &&
              trackId &&
              !warned.has(trackId) &&
              !firstNotice
            )
              return;
            const current = observe(event, trackId);
            if (!current) return;
            if (event.type === "approach" && trackId) warned.add(trackId);
            return announcement(
              current.type === "person_moved_away" && firstNotice
                ? { ...current, firstNotice }
                : current,
            );
          },
        });
      }
      if (
        message.type === "session.event" &&
        message.event === "handover_to_phone"
      ) {
        const key = message.event;
        notices.set(key, {
          key,
          expiresAt,
          priority: 2,
          text: () =>
            `She picked up your call on her phone. Introduce yourself with “Hi, it's Mara.” ${phoneExitCue[phoneExitStatus?.() ?? message.exitStatus]} Give lift directions once using the latest observation.`,
        });
      }
      if (message.type === "escalation.notice") {
        const { incidentId, firstName } = message.notice.acknowledgement;
        if (acknowledged.has(incidentId)) return;
        acknowledged.add(incidentId);
        const key = `contact_acknowledged:${incidentId}`;
        notices.set(key, {
          key,
          expiresAt: Infinity,
          priority: 4,
          text: () =>
            `Say exactly once: “By the way, I was able to contact ${firstName}.” Keep the reason private.`,
        });
      }
      flush();
    },
  };
}

function waitFor(
  socket: WebSocket,
  signal: AbortSignal,
  onMessage: (event: NonNullable<ReturnType<typeof readEvent>>) => boolean,
  start?: () => void,
) {
  return new Promise<void>((resolve, reject) => {
    function cleanup() {
      signal.removeEventListener("abort", fail);
      socket.off("error", fail);
      socket.off("close", fail);
      socket.off("open", opened);
      socket.off("message", message);
    }
    function fail() {
      cleanup();
      reject(new Error("Could not initialize the OpenAI voice connections."));
    }
    function opened() {
      start?.();
      if (!start) {
        cleanup();
        resolve();
      }
    }
    function message(data: Buffer) {
      const event = readEvent(data.toString());
      if (event?.type === "error") return fail();
      if (!event || !onMessage(event)) return;
      cleanup();
      resolve();
    }
    signal.addEventListener("abort", fail, { once: true });
    socket.once("error", fail);
    socket.once("close", fail);
    socket.once("open", opened);
    socket.on("message", message);
    if (signal.aborted) fail();
  });
}

export async function connectLiveCall(
  credentials: OpenAiCredentials,
  id: string,
  owner: LiveOwner,
  readMemories: () => { text: string }[],
  startup: AbortSignal,
  connect = openAiSocket,
  greetingSeeded = false,
) {
  const life = new AbortController();
  const live = connect(`/live/sessions/${id}/attach`, credentials);
  const asr = connect("/realtime?intent=transcription", credentials);
  const startedAt = Date.now();
  const send = (payload: object) => sendEvent(live, payload);
  const notices = createLiveNotices({
    announce: (content) => {
      flushContext();
      const event_id = randomUUID();
      if (
        send({
          type: /^(?:Warn briefly|Briefly)/u.test(content)
            ? "session.commentary.append"
            : "session.instructions.append",
          event_id,
          delegation_id: null,
          content: `Say this update aloud now, then listen. ${content}`,
        })
      )
        owner.log("live.announcement_requested", { cue: event_id });
    },
    observe: owner.observe,
    phoneExitStatus: owner.phoneExitStatus,
  });
  let active = false;
  let firstInput = true;
  let firstOutput = true;
  let ending = false;
  let latestContext: string | undefined;
  let contextSent: string | undefined;

  const turns = createLiveTurns({
    start: () => notices.speech(true),
    end(id) {
      notices.speech(false);
      if (active && !ending) owner.turnEnd(id);
    },
    final(turn) {
      if (!active || ending) return;
      owner.transcript(turn, async (context) => {
        const verified = await verifyLiveIntent(
          credentials,
          turn.text,
          context,
          turn.signal,
        );
        const advisory = turn.advisory();
        const result = reconcileLiveIntent(verified ?? "unclear", advisory);
        if (turn.current())
          owner.log("live.intent", {
            turn: turn.id,
            context,
            advisory,
            verified,
            result,
            ms: Date.now() - turn.endedAt,
          });
        return result;
      });
      if (!ending && turn.current()) delegation.requestLookup(turn.text);
    },
  });
  const delegationLife = new AbortController();
  const delegation = createLiveDelegation({
    send,
    log: owner.log,
    readMemories,
    camera: owner.camera,
    epoch: turns.epoch,
    textFor: turns.textFor,
    active: delegationLife.signal,
  });

  function stop() {
    if (life.signal.aborted) return;
    life.abort();
    delegationLife.abort();
    turns.cancel();
    clearInterval(ticker);
    clearTimeout(deadline);
    if (active)
      owner.log("live.session_closed", { durationMs: Date.now() - startedAt });
    owner.signal.removeEventListener("abort", stop);
    asr.close();
    if (send({ type: "session.close", event_id: randomUUID() })) {
      // Keep the sideband open briefly for the terminal event.
      const closeTimer = setTimeout(() => live.close(), 1000);
      closeTimer.unref();
      live.once("close", () => clearTimeout(closeTimer));
    } else live.close();
  }
  function failed() {
    if (life.signal.aborted) return;
    const notify = active;
    // Once the browser owns the farewell, a provider failure cannot cut it off.
    if (notify && !ending)
      owner.error("Mara’s GPT-Live voice connection closed.");
    stop();
  }

  function flushContext() {
    if (ending || !latestContext || latestContext === contextSent) return;
    if (
      send({
        type: "session.thinking.append",
        delegation_id: null,
        content: latestContext,
      })
    )
      contextSent = latestContext;
  }

  const ticker = setInterval(() => {
    notices.flush();
    flushContext();
  }, 300);
  const deadline = setTimeout(failed, DEADLINE_MS);
  ticker.unref();
  deadline.unref();
  owner.signal.addEventListener("abort", stop, { once: true });
  live.on("error", failed);
  asr.on("error", failed);
  live.on("close", failed);
  asr.on("close", failed);
  live.on("message", (data) => {
    const event = readEvent(data.toString());
    if (!event) return;
    if (event.type === "session.closed") {
      failed();
      live.close();
      return;
    }
    if (event.type === "session.started") owner.log("live.sideband_ready", {});
    if (!active || ending || life.signal.aborted) return;
    switch (event.type) {
      case "session.input_audio.append":
        if (typeof event.audio === "string" && asr.bufferedAmount < 192_000) {
          if (firstInput) {
            firstInput = false;
            owner.log("live.first_reflected_input", {
              ms: Date.now() - startedAt,
            });
          }
          sendEvent(asr, {
            type: "input_audio_buffer.append",
            audio: event.audio,
          });
        } else failed();
        break;
      case "session.output_audio.delta":
        if (hasSpeechEnergy(event.delta)) {
          notices.generated();
          if (firstOutput) {
            firstOutput = false;
            owner.log("live.first_generated_audio", {
              ms: Date.now() - startedAt,
            });
          }
        }
        break;
      case "session.instructions.appended":
      case "session.commentary.appended":
        owner.log("live.announcement_accepted", {
          cue:
            typeof event.client_event_id === "string"
              ? event.client_event_id
              : undefined,
        });
        break;
      case "session.input_transcript.delta":
      case "decision.event":
        turns.observe(event);
        break;
      case "error":
        owner.log("live.provider_event_error", {
          code: z
            .object({ code: z.string().regex(/^[a-z0-9_]{1,80}$/iu) })
            .safeParse(event.error).data?.code,
        });
        break;
      default:
        delegation.receive(event);
    }
  });
  asr.on("message", (data) => {
    const event = readEvent(data.toString());
    if (!active || ending || life.signal.aborted || !event) return;
    if (event.type === "error") return failed();
    turns.asr(event);
  });

  const untilReady = AbortSignal.any([startup, owner.signal, life.signal]);
  try {
    await Promise.all([
      waitFor(live, untilReady, () => false),
      waitFor(
        asr,
        untilReady,
        (event) => event.type === "session.updated",
        () => {
          sendEvent(asr, {
            type: "session.update",
            session: {
              type: "transcription",
              audio: {
                input: {
                  format: { type: "audio/pcm", rate: 24_000 },
                  transcription: { model: "gpt-transcribe" },
                  turn_detection: {
                    type: "server_vad",
                    prefix_padding_ms: 300,
                    silence_duration_ms: 750,
                    threshold: 0.5,
                  },
                },
              },
            },
          });
        },
      ),
    ]);
    if (untilReady.aborted)
      throw new Error("OpenAI voice initialization cancelled.");
    active = true;
    owner.install({
      close: stop,
      state: notices.state,
      notify(message) {
        if (
          greetingSeeded &&
          message.type === "scene.announce" &&
          message.event.type === "arrival_offer"
        ) {
          greetingSeeded = false;
          return;
        }
        if (message.type === "scene.context")
          latestContext = formatContext(message.context);
        if (message.type === "session.close_voice") {
          ending = true;
          delegationLife.abort();
          turns.cancel();
          send({ type: "session.input_audio.mute" });
        }
        notices.notify(message);
      },
    });
  } catch (error) {
    stop();
    throw error;
  }
}
