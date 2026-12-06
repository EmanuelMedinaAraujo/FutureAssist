import { mkdirSync, writeFileSync } from "node:fs";
import { setTimeout as sleep } from "node:timers/promises";
import { createTranscriptMatcher } from "../apps/server/src/transcript-matcher.ts";
import { formatActionResult } from "../packages/shared/src/vehicle.ts";
import {
  formatAnnouncement,
  formatCovertAction,
} from "../packages/shared/src/voice.ts";
import { setupFor } from "./live.mjs";
import { audioFor, frameMs, silence } from "./s2s-audio.mjs";

const match = createTranscriptMatcher();
const approach = formatAnnouncement(
  {
    type: "approach",
    direction: "ahead_right",
    distance_m: 5,
    behaviour: "walking quickly towards you",
    landmark: "stairs",
    landmark_distance_m: 7,
  },
  "high",
);

export async function speechRun(item, key, recording) {
  const chunks = [];
  const trace = [];
  const started = performance.now();
  const now = () => performance.now() - started;
  const address = new URL(
    "wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent",
  );
  address.searchParams.set("key", key);
  const socket = new WebSocket(address);
  socket.binaryType = "arraybuffer";
  let ready = false;
  let failure;
  let current;
  let microphone;
  let nextFrame;
  let playbackEnd = 0;
  let priorReply;
  let overlap = false;
  const send = (payload) => socket.send(JSON.stringify(payload));
  function audio(frame) {
    send({
      realtimeInput: {
        audio: {
          mimeType: "audio/pcm;rate=16000",
          data: frame.toString("base64"),
        },
      },
    });
  }
  function turn(input, source) {
    current = {
      input,
      source,
      text: "",
      calls: [],
      firstAudioMs: null,
      audioTimes: [],
      heard: "",
    };
    trace.push(current);
    return current;
  }
  function event(text, complete = true, newTurn = true) {
    if (newTurn) turn(text, "app_event");
    send({
      clientContent: {
        turns: [{ role: "user", parts: [{ text }] }],
        turnComplete: complete,
      },
    });
  }
  const providerError = (message, quota = false) =>
    Object.assign(Error(message), { quota });
  socket.onopen = () => send({ setup: setupFor(item.id) });
  socket.onerror = () => {
    failure = providerError("Live WebSocket transport error");
  };
  socket.onclose = ({ code, reason }) => {
    failure = providerError(
      `Live WebSocket closed (${code})`,
      code === 1013 || /quota|rate.limit|resource.exhausted/i.test(reason),
    );
  };
  socket.onmessage = ({ data }) => {
    try {
      const msg = JSON.parse(
        typeof data === "string" ? data : Buffer.from(data).toString(),
      );
      if (msg.error) {
        failure = providerError(
          `Live provider error ${Number(msg.error.code)}`,
          Number(msg.error.code) === 429,
        );
        return;
      }
      if (msg.setupComplete) ready = true;
      if (!current) return;
      const sc = msg.serverContent;
      const at = now();
      if (microphone && sc?.inputTranscription?.text)
        microphone.heard += sc.inputTranscription.text;
      if (sc?.interrupted) {
        if (overlap && microphone.interruptMs == null)
          microphone.interruptMs = at;
        playbackEnd = at;
      }
      if (sc?.outputTranscription?.text)
        current.text += sc.outputTranscription.text;
      for (const part of sc?.modelTurn?.parts ?? []) {
        if (
          !part.inlineData?.mimeType?.startsWith("audio/") ||
          !part.inlineData.data
        )
          continue;
        const pcm = Buffer.from(part.inlineData.data, "base64");
        if (recording) chunks.push(pcm);
        playbackEnd = Math.max(at, playbackEnd) + pcm.length / 48;
        let audible = false;
        for (let i = 0; i + 1 < pcm.length && !audible; i += 2)
          audible = Math.abs(pcm.readInt16LE(i)) > 32;
        if (audible) {
          current.firstAudioMs ??= at;
          current.audioTimes.push(at);
          if (current === priorReply && microphone)
            microphone.lastPriorAudioMs = at;
        }
      }
      const responses = [];
      for (const call of msg.toolCall?.functionCalls ?? []) {
        const args = call.args ?? {};
        const allowed =
          call.name === "end_companion_call" &&
          ((item.end && args.reason === item.end.reason) ||
            (item.hangUp &&
              args.reason === "user_request" &&
              microphone?.input === item.script)) &&
          Object.keys(args).length === 1;
        const action =
          call.name === "vehicle_action" && match(microphone?.heard ?? "");
        const response = allowed
          ? { status: "requested", reason: args.reason }
          : action?.kind === "vehicle" && action.action === args.action
            ? { status: "done" }
            : { status: "denied" };
        current.calls.push({
          name: call.name,
          args,
          response,
          atMs: at,
          speechBeforeResult: current.text,
        });
        responses.push({
          id: call.id,
          name: call.name,
          response: { result: JSON.stringify(response) },
        });
      }
      if (responses.length)
        send({ toolResponse: { functionResponses: responses } });
      // Gemini sends the interrupted joke's turnComplete after interrupted.
      // Keep that terminal event on the joke, then switch to the new turn.
      if (sc?.turnComplete) {
        current.completedMs = at;
        if (overlap) {
          overlap = false;
          current = microphone;
        }
      }
    } catch {
      failure = providerError("Malformed Live event");
    }
  };

  async function waitFor(condition, maxMs) {
    const deadline = now() + maxMs;
    while (!failure && !condition() && now() < deadline) {
      if (ready && nextFrame != null) {
        await sleep(Math.max(0, nextFrame - now()));
        if (failure) break;
        audio(silence);
        nextFrame += frameMs;
      } else {
        await sleep(frameMs);
      }
    }
    if (failure) throw failure;
    return Boolean(condition());
  }
  async function speak(input, clip, warning) {
    const audioClip = audioFor(clip);
    const previous = current;
    microphone = turn(input, "microphone");
    if (previous === priorReply && previous) {
      overlap = true;
      current = previous;
      microphone.playingAtStart = playbackEnd > now();
    }
    const start = Math.max(now(), nextFrame ?? 0);
    microphone.speechStartMs = start;
    microphone.speechEndMs = start + audioClip.durationMs;
    for (const [i, frame] of audioClip.frames.entries()) {
      await sleep(Math.max(0, start + i * frameMs - now()));
      if (failure) throw failure;
      audio(frame);
      if (warning && i === Math.floor(audioClip.frames.length / 2)) {
        microphone.warningSentMs = now();
        microphone.warning = approach;
        event(approach, true, false);
      }
    }
    nextFrame = start + audioClip.frames.length * frameMs;
    return microphone;
  }

  try {
    if (!(await waitFor(() => ready, 8000)))
      throw providerError("Live setup timed out");
    if (item.prelude) {
      nextFrame = now();
      event(formatAnnouncement(item.prelude, "low"));
      if (
        !(await waitFor(
          () => current.completedMs && playbackEnd <= now(),
          12000,
        ))
      )
        throw providerError("Offer did not finish");
    }
    if (item.barge) {
      priorReply = await speak("Mara, can you tell me a joke?", {
        id: item.barge,
      });
      if (!(await waitFor(() => priorReply.firstAudioMs != null, 12000)))
        throw providerError("No audio to interrupt");
    }
    const target = await speak(item.script, item, item.warning);
    await waitFor(() => !overlap && target.completedMs && target.heard, 9500);
    const matched = match(target.heard);
    if (matched?.kind === "vehicle") {
      event(formatActionResult(matched.action, "done"));
      await waitFor(() => current.completedMs, 8000);
    } else if (matched?.kind === "deterrent") {
      event(formatCovertAction({ type: "deterrent_triggered" }), false);
      await waitFor(() => current.completedMs, 1000);
    }
    return {
      trace,
      target,
      matched: matched?.kind === "vehicle" ? matched.action : matched?.kind,
    };
  } catch (error) {
    error.trace = trace;
    throw error;
  } finally {
    if (socket.readyState < WebSocket.CLOSING) socket.close(1000);
    if (recording && chunks.length) {
      const directory = new URL("./results/s2s-audio/", import.meta.url);
      mkdirSync(directory, { recursive: true });
      writeFileSync(
        new URL(`${recording}.pcm`, directory),
        Buffer.concat(chunks),
      );
    }
  }
}
