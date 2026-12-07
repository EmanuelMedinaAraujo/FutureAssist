import { randomUUID } from "node:crypto";
import {
  type EscalationIncident,
  type EscalationServerMessage,
  isCompanionActive,
  type ServerMessage,
  type SessionSnapshot,
  sessionInput,
  simulationInput,
  type VoiceProviderName,
  type VoiceTranscriptMessage,
  vehicleActions,
  voiceProviderNames,
} from "@night-companion/shared";
import type { FastifyRequest } from "fastify";
import type { WebSocket } from "ws";
import { z } from "zod";
import { createCompanionSession } from "./companion-session.js";
import { createGarage } from "./garage.js";
import type { LiveOwner, LivePeer } from "./live/call.js";
import { type PlaytestFields, playtestLog } from "./playtest-log.js";
import { escalationInput, type SafetyRuntime } from "./safety/runtime.js";
import { normalizeTranscript } from "./transcript-matcher.js";
import { createVoiceActions } from "./voice-actions.js";

const HEARTBEAT_INTERVAL_MS = 5_000;
const HEARTBEAT_TIMEOUT_MS = 2 * HEARTBEAT_INTERVAL_MS + 2_000;
const DISCONNECTED_RETENTION_MS = 5 * 60_000;
const transcriptFields = {
  type: z.literal("voice.transcript"),
  turnId: z.string().min(1).max(128),
  text: z.string().max(4096),
};

const clientMessage = z.union([
  simulationInput,
  sessionInput,
  escalationInput,
  z.object({ type: z.literal("heartbeat"), timestamp: z.number() }),
  z.object({
    ...transcriptFields,
    role: z.literal("user"),
    final: z.literal(true),
    source: z.literal("microphone"),
  }),
  z.object({
    ...transcriptFields,
    role: z.literal("agent"),
    correction: z.boolean().optional(),
  }),
  z.object({
    type: z.literal("voice.state"),
    state: z.enum(["connecting", "listening", "speaking", "ended"]),
    reason: z.string().max(128).optional(),
  }),
  z.object({
    type: z.literal("vehicle.result"),
    id: z.uuid(),
    status: z.enum(["done", "denied"]),
  }),
  z.object({
    type: z.literal("vehicle.tool"),
    id: z.string().min(1).max(128),
    action: z.enum(vehicleActions),
  }),
]);

export function createHeartbeatTracker(
  safety: Pick<
    SafetyRuntime,
    | "hooks"
    | "profile"
    | "endPhrase"
    | "matchTranscript"
    | "matchSemantic"
    | "hasContact"
    | "transcript"
    | "bind"
    | "forget"
    | "respond"
  > &
    Partial<Pick<SafetyRuntime, "classifyEnd" | "classifyOffer">>,
  onTranscript?: (clientId: string, transcript: VoiceTranscriptMessage) => void,
  defaultProvider: VoiceProviderName = "gemini",
) {
  function createClient(mode: VoiceProviderName) {
    const client = {
      socket: undefined as WebSocket | undefined,
      lastSeen: Date.now(),
      heartbeatAt: Date.now() + HEARTBEAT_INTERVAL_MS,
      disconnectedAt: undefined as number | undefined,
      voicePhase: undefined as "connecting" | "connected" | "ended" | undefined,
    };
    let live: { controller: AbortController; peer?: LivePeer } | undefined;
    let lastSession: Pick<SessionSnapshot, "state" | "sessionId"> | undefined;
    const log = (event: string, fields?: PlaytestFields) =>
      playtestLog(companion.snapshot().sessionId, event, fields);
    const send = (message: ServerMessage) => {
      if (message.type === "session.state") {
        const { sessionId, state } = message;
        const before =
          lastSession?.sessionId === sessionId ? lastSession.state : undefined;
        if (before !== state) log("session.state", { from: before, state });
        lastSession = { sessionId, state };
        if (
          before !== state &&
          message.endedAt !== undefined &&
          state !== "RESOLVED"
        )
          actions.cancelClassification();
      }
      const { socket } = client;
      if (!socket || socket.readyState !== socket.OPEN) return;
      socket.send(JSON.stringify(message));
      live?.peer?.notify(message);
      switch (message.type) {
        case "scene.announce": {
          const { event, urgency, trackId } = message;
          log("scene.announce", {
            event: event.type,
            urgency,
            track: trackId,
            distance_m:
              event.type === "approach" ? event.distance_m : undefined,
            direction: "direction" in event ? event.direction : undefined,
          });
          break;
        }
        case "session.event":
          log("session.event", { event: message.event });
          break;
        case "session.close_voice":
          log("session.close_voice", { afterReply: message.afterReply });
          break;
        case "vehicle.command":
          log("vehicle.command", {
            command: message.id,
            actions: message.actions.join(","),
          });
          break;
        case "vehicle.tool_result":
          log("vehicle.tool_result", {
            tool: message.id,
            status: message.status,
          });
          break;
      }
    };
    let unbind: (() => void) | undefined;
    let pendingNotice: EscalationServerMessage | undefined;
    const companion = createCompanionSession({
      safety: {
        ...safety.hooks,
        sessionStarted(session) {
          safety.hooks.sessionStarted(
            mode === "gpt-live" ? { ...session, simulatedOnly: true } : session,
          );
        },
      },
      userName: () => safety.profile().name,
      endPhrase: safety.endPhrase,
      classifyEnd: safety.classifyEnd,
      classifyOffer: safety.classifyOffer,
      onStarted: bindSafety,
      onOfferResponse(accept, text) {
        log("session.offer_response", {
          response:
            accept === undefined ? "unclear" : accept ? "accepted" : "declined",
          input: text === undefined ? "control" : "speech",
          text: mode === "gpt-live" ? undefined : text,
        });
      },
      send,
      onTransition: () => garage.publishContext(),
    });
    const garage = createGarage(send, {
      observe: companion.observe,
      state: () => companion.snapshot().state,
      noticed: companion.noticed,
    });
    function bindSafety(id: string) {
      unbind?.();
      unbind = safety.bind(id, (message) => {
        if (message.type === "escalation.notice" && !companion.voiceConnected())
          pendingNotice = message;
        else send(message);
      });
    }
    function unbindSafety() {
      unbind?.();
      unbind = undefined;
    }
    function forgetSafety(id = companion.snapshot().sessionId) {
      unbindSafety();
      safety.forget(id);
      pendingNotice = undefined;
    }
    function flushNotice() {
      if (pendingNotice && companion.voiceConnected()) {
        send(pendingNotice);
        pendingNotice = undefined;
      }
    }
    const actions = createVoiceActions(send, garage.apply, {
      match: safety.matchTranscript,
      matchSemantic(text, signal, matched) {
        // A resolved alert keeps the call live, and the phrase must still
        // work then; a call that ended safely or by request does not.
        const { endedAt, state } = companion.snapshot();
        if (
          (endedAt === undefined || state === "RESOLVED") &&
          client.voicePhase !== "ended"
        )
          return safety.matchSemantic(text, signal, matched);
      },
      onMatch({ rule, layer }) {
        if (rule.kind !== "vehicle")
          log("voice.code_phrase", { rule: rule.id, kind: rule.kind, layer });
      },
      alertFriends() {
        if (!companion.alertFriends("code_phrase"))
          log("voice.code_phrase_ignored", {
            state: companion.snapshot().state,
          });
      },
      onResult(id, actions, status) {
        log("vehicle.result", {
          command: id,
          actions: actions.join(","),
          status,
        });
      },
    });
    const toolResults = new Map<string, Promise<"requested" | "denied">>();
    function finishTool(id: string, perform: () => boolean | Promise<boolean>) {
      const result =
        toolResults.get(id) ??
        Promise.resolve(perform()).then((ok) => (ok ? "requested" : "denied"));
      toolResults.set(id, result);
      if (toolResults.size > 256) {
        const oldest = toolResults.keys().next();
        if (!oldest.done) toolResults.delete(oldest.value);
      }
      void result.then((status) => {
        if (toolResults.get(id) === result)
          send({ type: "session.tool_result", id, status });
      });
    }
    function clearVoice() {
      actions.clear();
      toolResults.clear();
    }
    function stopLive() {
      const current = live;
      live = undefined;
      current?.controller.abort();
      current?.peer?.close();
    }

    function reserveLive(clientId: string): LiveOwner | undefined {
      if (
        mode !== "gpt-live" ||
        live ||
        client.socket?.readyState !== client.socket?.OPEN ||
        !client.socket
      )
        return;
      const reserved = {
        controller: new AbortController(),
        peer: undefined as LivePeer | undefined,
      };
      live = reserved;
      return {
        signal: reserved.controller.signal,
        name: () => safety.profile().name,
        shouldOffer: () => companion.snapshot().state === "GUARD_MODE",
        phoneExitStatus: companion.phoneExitStatus,
        install(peer) {
          if (live !== reserved) return peer.close();
          reserved.peer = peer;
          garage.publishContext(true);
        },
        error(message) {
          if (live !== reserved) return;
          send({ type: "voice.live_error", message });
          stopLive();
        },
        log,
        turnEnd(turnId) {
          log("live.turn_end", { turn: turnId });
          send({ type: "voice.live_turn_end", turnId });
        },
        transcript(turn, interpret) {
          if (
            live !== reserved ||
            !turn.current() ||
            !companion.voiceConnected()
          )
            return;
          const { state, endedAt, sessionId } = companion.snapshot();
          if (endedAt !== undefined && state !== "RESOLVED") return;
          const transcript = {
            type: "voice.transcript",
            role: "user",
            source: "microphone",
            final: true,
            turnId: turn.id,
            text: turn.text,
          } satisfies VoiceTranscriptMessage;
          if (onTranscript) onTranscript(clientId, transcript);
          else
            log("live.transcript_final", {
              turn: turn.id,
              ms: Date.now() - turn.endedAt,
            });
          send({
            type: "voice.live_transcript",
            turnId: turn.id,
            text: turn.text,
          });
          safety.transcript(sessionId, transcript);
          // Both exact/configured code phrases can be handled in this turn.
          // These actions are independent of any Decisions or Responses output.
          actions.verifiedTranscript(turn.id, turn.text);
          const spoken = normalizeTranscript(turn.text);
          if (isCompanionActive(state)) {
            const contact =
              /^(?:mara )?(?:(?:can|could|would) you )?(?:please )?(?:call|contact|alert) ([\p{L}]+)(?: please)?$/u.exec(
                spoken,
              )?.[1];
            if (contact && safety.hasContact(contact))
              companion.alertFriends("explicit_request", contact);
            const firstSentence = normalizeTranscript(
              turn.text.split(/[.!?]/u, 1)[0] ?? "",
            );
            const camera =
              /^(?:mara )?(?:(?:can|could|would) you )?(?:please )?show (?:me )?(?:all )?(?:(?:the|a) )?(?:(front|right|rear|left|back) )?cameras?(?: please)?$/u.exec(
                firstSentence,
              ) ??
              /^(?:mara )?what (?:does|can) the (front|right|rear|left|back) camera see$/u.exec(
                firstSentence,
              );
            if (camera && garage.cameraObservation().status === "observed")
              send({
                type: "voice.live_camera",
                camera:
                  camera[1] === "back"
                    ? "rear"
                    : (camera[1] ??
                      (/\ball (?:the )?cameras\b/u.test(spoken)
                        ? "all"
                        : "auto")),
              });
          }
          companion.transcript(turn.id, turn.text, {
            current: turn.current,
            nearElevator: garage.nearElevator,
            interpret,
          });
        },
        observe: garage.currentAnnouncement,
        camera: garage.cameraObservation,
      };
    }
    return Object.assign(client, {
      mode,
      send,
      log,
      companion,
      garage,
      actions,
      finishTool,
      clearVoice,
      stopLive,
      reserveLive,
      livePeer: () => live?.peer,
      bindSafety,
      unbindSafety,
      forgetSafety,
      flushNotice,
    });
  }

  const clients = new Map<string, ReturnType<typeof createClient>>();

  function detach(client: ReturnType<typeof createClient>, socket: WebSocket) {
    if (client.socket !== socket) return;
    client.socket = undefined;
    client.disconnectedAt = Date.now();
    client.unbindSafety();
    if (client.voicePhase === "connecting" || client.voicePhase === "connected")
      client.log("voice.state", {
        state: "disconnected",
        reason: "app_socket_disconnected",
      });
    client.voicePhase = undefined;
    client.companion.socket(false);
    client.stopLive();
    client.clearVoice();
  }

  const timer = setInterval(() => {
    const now = Date.now();
    for (const [clientId, client] of clients) {
      const { socket } = client;
      if (socket && now - client.lastSeen >= HEARTBEAT_TIMEOUT_MS) {
        detach(client, socket);
        socket.terminate();
      } else if (socket && now >= client.heartbeatAt) {
        client.heartbeatAt = now + HEARTBEAT_INTERVAL_MS;
        client.send({ type: "heartbeat", timestamp: now });
      }
      client.companion.tick(now);
      if (
        client.disconnectedAt &&
        now - client.disconnectedAt >= DISCONNECTED_RETENTION_MS &&
        client.companion.snapshot().state !== "ESCALATING"
      ) {
        client.garage.dispose();
        client.forgetSafety();
        clients.delete(clientId);
      }
    }
  }, 250);
  timer.unref();

  function track(socket: WebSocket, request?: FastifyRequest) {
    const query = z
      .object({
        resume: z.uuid().optional(),
        provider: z.enum(voiceProviderNames).optional(),
      })
      .safeParse(request?.query ?? {});
    if (!query.success)
      return socket.close(1008, "Invalid simulator connection");
    const { resume, provider: mode = defaultProvider } = query.data;
    const clientId = resume ?? randomUUID();
    let client = clients.get(clientId);
    if (client && client.mode !== mode)
      return socket.close(1008, "Voice provider changed");
    const resumed = Boolean(client);
    if (!client) {
      client = createClient(mode);
      clients.set(clientId, client);
    }
    const { send, log, companion, garage, actions, finishTool } = client;
    const previous = client.socket;
    if (previous) {
      detach(client, previous);
      previous.terminate();
    }
    client.socket = socket;
    client.lastSeen = Date.now();
    client.heartbeatAt = client.lastSeen + HEARTBEAT_INTERVAL_MS;
    client.disconnectedAt = undefined;
    companion.socket(true);

    socket.on("message", (data, isBinary) => {
      if (client.socket !== socket) return;
      const parsed = isBinary ? undefined : parseMessage(data.toString());
      if (!parsed) {
        send({
          type: "error",
          code: "invalid_message",
          message: "Invalid client message.",
        });
        return;
      }
      switch (parsed.type) {
        case "heartbeat":
          client.lastSeen = Date.now();
          break;
        case "voice.transcript":
          if (mode === "gpt-live") return;
          if (onTranscript) onTranscript(clientId, parsed);
          else
            log("voice.transcript", {
              role: parsed.role,
              text: parsed.text,
              correction:
                parsed.role === "agent" && parsed.correction ? true : undefined,
            });
          safety.transcript(companion.snapshot().sessionId, parsed);
          if (parsed.role === "user")
            companion.transcript(parsed.turnId, parsed.text);
          break;
        case "voice.state": {
          if (mode === "gpt-live") {
            if (
              (parsed.state === "listening" || parsed.state === "speaking") &&
              !client.livePeer()
            )
              return;
            if (parsed.state === "ended") client.stopLive();
            else client.livePeer()?.state(parsed.state);
          }
          const phase =
            parsed.state === "listening" || parsed.state === "speaking"
              ? "connected"
              : parsed.state;
          if (phase !== client.voicePhase) {
            client.voicePhase = phase;
            log("voice.state", {
              state: phase,
              reason: parsed.reason,
            });
          }
          if (parsed.state === "connecting" || parsed.state === "ended")
            client.clearVoice();
          companion.voice(
            mode === "gpt-live" && parsed.reason === "safe_arrival"
              ? { ...parsed, reason: undefined }
              : parsed,
          );
          client.flushNotice();
          break;
        }
        case "vehicle.tool":
          if (mode === "gpt-live") return;
          log("vehicle.tool", { tool: parsed.id, action: parsed.action });
          break;
        case "session.offer_response":
          companion.respond(parsed.accept);
          break;
        case "session.call_answer":
          log("session.call_answer", {
            accept: parsed.accept,
            answered: companion.answer(parsed.accept),
          });
          break;
        case "session.end":
          if (mode === "gpt-live" && parsed.id) return;
          if (mode === "gpt-live" && parsed.reason === "safe_arrival") {
            if (garage.nearElevator()) companion.endWithFarewell(parsed.reason);
          } else if (parsed.id)
            finishTool(parsed.id, () => companion.endFromTool(parsed.reason));
          else companion.end(parsed.reason);
          break;
        case "session.contact_friend":
          if (mode === "gpt-live") return;
          finishTool(parsed.id, () => {
            const firstName = parsed.name.trim();
            const accepted =
              safety.hasContact(firstName) &&
              companion.alertFriends("explicit_request", firstName);
            log("session.contact_friend", {
              contact: firstName,
              status: accepted ? "requested" : "denied",
            });
            return accepted;
          });
          break;
        case "escalation.response":
          safety.respond(
            companion.snapshot().sessionId,
            parsed.id,
            parsed.response,
          );
          break;
        case "simulation.reset": {
          const id = companion.snapshot().sessionId;
          garage.handle(parsed);
          companion.reset();
          client.stopLive();
          client.forgetSafety(id);
          client.clearVoice();
          break;
        }
        case "perception.frame":
        case "vehicle.set":
          garage.handle(parsed);
          break;
        case "simulation.deterrent":
          garage.handle(parsed);
          log("vehicle.result", {
            actions: "flash_lights,honk",
            source: "simulation",
            status: "done",
          });
          break;
        case "simulation.drop":
          companion.drop();
          garage.handle(parsed);
          break;
      }
      actions.handle(parsed);
    });
    socket.once("close", () => detach(client, socket));
    socket.on("error", () => {
      detach(client, socket);
      socket.terminate();
    });
    send({
      type: "hello",
      clientId,
      heartbeatIntervalMs: HEARTBEAT_INTERVAL_MS,
      resumed,
    });
    companion.publish();
    if (resumed) {
      const session = companion.snapshot();
      if (session.startedAt !== undefined) client.bindSafety(session.sessionId);
      garage.publish();
      garage.publishContext(true);
    }
  }

  return {
    track,
    reserveLive: (clientId: string) =>
      clients.get(clientId)?.reserveLive(clientId),
    hasLive: (clientId: string) => Boolean(clients.get(clientId)?.livePeer()),
    lastSeen: (clientId: string) => clients.get(clientId)?.lastSeen,
    onIncident(incident: EscalationIncident) {
      const companion = [...clients.values()].find(
        (client) =>
          client.companion.snapshot().sessionId === incident.sessionId,
      )?.companion;
      const entry = incident.timeline.at(-1);
      if (!entry) return;
      const { event, contact, channel } = entry;
      playtestLog(incident.sessionId, "escalation.event", {
        incident: incident.id,
        event,
        contact,
        channel,
        reason: incident.reason,
      });
      if (event === "started") companion?.escalate();
      if (event === "acknowledged") companion?.resolve("contact_acknowledged");
      if (event === "unanswered") companion?.resolve("unanswered");
    },
    stop() {
      clearInterval(timer);
      for (const client of clients.values()) {
        client.garage.dispose();
        client.stopLive();
        client.clearVoice();
        client.forgetSafety();
      }
    },
  };
}

function parseMessage(raw: string) {
  try {
    return clientMessage.safeParse(JSON.parse(raw)).data;
  } catch {
    return undefined;
  }
}
