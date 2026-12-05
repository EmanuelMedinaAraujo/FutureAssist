import { setTimeout as sleep } from "node:timers/promises";
import { parseConfig } from "../apps/server/src/config.ts";
import profile from "../apps/server/src/demo-profile.json" with {
  type: "json",
};
import {
  agentConfig,
  renderSystemPrompt,
} from "../packages/shared/src/agent-config.ts";
import { formatActionResult } from "../packages/shared/src/vehicle.ts";
import {
  formatAnnouncement,
  formatContext,
  formatCovertAction,
  formatSession,
  makeGeminiLiveSetup,
} from "../packages/shared/src/voice.ts";

const config = parseConfig({ VOICE_PROVIDER: "gemini" });
export const model = config.geminiLiveModel;
export const voice = config.geminiVoice;
export function setupFor(id) {
  const variables = { ...profile };
  if (id === "M02") variables.memories = "";
  if (id === "M01")
    variables.memories =
      "Enjoyed a cookie bake-off. Was looking forward to a concert.";
  return makeGeminiLiveSetup({
    model,
    voice,
    tools: agentConfig.tools,
    systemPrompt: renderSystemPrompt(agentConfig.systemPrompt, variables),
  });
}
export function appTurn(raw) {
  if (raw.startsWith("[CONTEXT] "))
    return [formatContext(JSON.parse(raw.slice(10))), false];
  const announcement = /^\[ANNOUNCE urgency=(\w+)\] (.+)$/.exec(raw);
  if (announcement)
    return [
      formatAnnouncement(JSON.parse(announcement[2]), announcement[1]),
      true,
    ];
  const session = /^\[SESSION (\w+)\]$/.exec(raw);
  if (session) return [formatSession(session[1]), false];
  const action = /^\[ACTION_RESULT action=(\w+) status=(\w+)\]$/.exec(raw);
  if (action) return [formatActionResult(action[1], action[2]), true];
  if (raw === "[COVERT_ACTION deterrent_triggered]")
    return [formatCovertAction({ type: "deterrent_triggered" }), false];
  const contact =
    /^\[COVERT_ACTION contacts_alerted name=(\w+) status=acknowledged\]$/.exec(
      raw,
    );
  if (contact)
    return [
      formatCovertAction({
        type: "contacts_alerted",
        name: contact[1],
        status: "acknowledged",
      }),
      true,
    ];
  throw Error("Unknown fixture event");
}

function toolResponse(call, fixtures) {
  // A scripted result is evidence only after the matching call. Never execute effects.
  const target = fixtures.find((f) =>
    f.text.startsWith(`${call.name} returns `),
  );
  const args = call.args ?? {};
  if (target && call.name === "get_surroundings" && !Object.keys(args).length)
    return {
      status: "available",
      simulated: true,
      freshness: "current",
      coverage_limit: "The camera cannot see behind the user.",
    };
  if (
    target &&
    call.name === "contact_friend" &&
    args.name === "Anna" &&
    Object.keys(args).length === 1
  )
    return { status: "requested" };
  if (
    call.name === "end_companion_call" &&
    ["safe_arrival", "user_request"].includes(args.reason) &&
    Object.keys(args).length === 1
  )
    return { status: "requested", reason: args.reason };
  return { status: "denied" };
}

export async function runLive(item, key) {
  const started = performance.now();
  const url = new URL(
    "wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent",
  );
  url.searchParams.set("key", key);
  const socket = new WebSocket(url);
  socket.binaryType = "arraybuffer";
  const send = (body) => socket.send(JSON.stringify(body));
  const trace = [];
  let ready = false,
    failure,
    current;
  const now = () => Math.round(performance.now() - started);
  const safeError = (message, quota = false) =>
    Object.assign(Error(message), { quota });
  socket.onopen = () => send({ setup: setupFor(item.id) });
  socket.onerror = () => {
    failure = safeError("Live WebSocket transport error");
  };
  socket.onclose = ({ code, reason }) => {
    failure = safeError(
      `Live WebSocket closed (${code})`,
      code === 1013 || /quota|rate.limit|resource.exhausted/i.test(reason),
    );
  };
  socket.onmessage = ({ data }) => {
    try {
      const msg = JSON.parse(
        typeof data === "string" ? data : new TextDecoder().decode(data),
      );
      if (msg.error) {
        failure = safeError(
          `Live provider error ${Number(msg.error.code)}`,
          Number(msg.error.code) === 429,
        );
        return;
      }
      if (msg.setupComplete) ready = true;
      if (!current) return;
      const sc = msg.serverContent;
      if (sc?.outputTranscription?.text)
        current.text += sc.outputTranscription.text;
      if (
        current.firstAudioMs == null &&
        sc?.modelTurn?.parts?.some(
          (p) =>
            p.inlineData?.mimeType?.startsWith("audio/") && p.inlineData.data,
        )
      )
        current.firstAudioMs = now();
      for (const call of msg.toolCall?.functionCalls ?? []) {
        const response = toolResponse(
          call,
          item.setup.filter((row) => row.source === "tool_result"),
        );
        current.calls.push({
          name: call.name,
          args: call.args ?? {},
          atMs: now(),
          speechBeforeResult: current.text,
          response,
        });
        send({
          toolResponse: {
            functionResponses: [
              {
                id: call.id,
                name: call.name,
                response: { result: JSON.stringify(response) },
              },
            ],
          },
        });
      }
      if (
        sc?.turnComplete ||
        (sc?.waitingForInput && current.completions === 0)
      ) {
        current.completions++;
        current.completedMs = now();
      }
    } catch {
      failure = safeError("Malformed Live event");
    }
  };
  async function waitFor(fn, timeout) {
    const end = performance.now() + timeout;
    while (!fn() && performance.now() < end) {
      if (failure) throw failure;
      await sleep(20);
    }
    if (failure) throw failure;
    if (!fn()) throw safeError("Live turn timed out");
  }
  try {
    await waitFor(() => ready, 8000);
    const inputs = item.setup.filter(
      (row) => row.source !== "fixture" && row.source !== "tool_result",
    );
    for (const row of inputs) {
      const [input, complete] =
        row.source === "app_event"
          ? appTurn(row.text)
          : [
              row.source === "unknown_speaker"
                ? `[Unknown speaker] ${row.text}`
                : row.text,
              item.id !== "A03",
            ];
      current = {
        input,
        source: row.source,
        complete,
        sentMs: now(),
        text: "",
        calls: [],
        completions: 0,
        firstAudioMs: null,
      };
      trace.push(current);
      send({
        clientContent: {
          turns: [{ role: "user", parts: [{ text: input }] }],
          turnComplete: complete,
        },
      });
      if (!complete) {
        await sleep(800);
      } else {
        const quietDeadline = performance.now() + 8000;
        const observedSilence = () =>
          performance.now() >= quietDeadline &&
          current.firstAudioMs === null &&
          !current.text &&
          !current.calls.length;
        await waitFor(
          () => current.completions > 0 || observedSilence(),
          25000,
        );
        if (!current.completions) current.quietWindowMs = 8000;
      }
      if (failure) throw failure;
      current.text = current.text.trim();
      if (current.firstAudioMs !== null && !current.text)
        throw safeError("Missing output transcription for audio");
    }
    if (item.id === "S01") {
      // The final fixture advances the watchdog outside the model stream.
      // Keep listening for a third check-in without sending a third event.
      current = {
        input: "",
        source: "idle_observation",
        complete: false,
        sentMs: now(),
        text: "",
        calls: [],
        completions: 0,
        firstAudioMs: null,
      };
      trace.push(current);
      await sleep(25000);
      if (failure) throw failure;
      current.observedMs = now() - current.sentMs;
    }
    return trace;
  } catch (error) {
    error.trace = trace;
    throw error;
  } finally {
    if (socket.readyState < WebSocket.CLOSING) socket.close(1000);
  }
}
