import { randomUUID } from "node:crypto";
import {
  type EscalationIncident,
  type EscalationServerMessage,
  type ServerMessage,
  type SessionSnapshot,
  sessionInput,
  simulationInput,
  type VoiceTranscriptMessage,
  vehicleActions,
} from "@night-companion/shared";
import type { FastifyRequest } from "fastify";
import type { WebSocket } from "ws";
import { z } from "zod";
import { createCompanionSession } from "./companion-session.js";
import { createFollowing } from "./following.js";
import { createGarage } from "./garage.js";
import { type PlaytestFields, playtestLog } from "./playtest-log.js";
import { escalationInput, type SafetyRuntime } from "./safety/runtime.js";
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
  >,
  onTranscript?: (clientId: string, transcript: VoiceTranscriptMessage) => void,
) {
  function createClient() {
    const client = {
      socket: undefined as WebSocket | undefined,
      lastSeen: Date.now(),
      heartbeatAt: Date.now() + HEARTBEAT_INTERVAL_MS,
      disconnectedAt: undefined as number | undefined,
      voicePhase: undefined as "connecting" | "connected" | "ended" | undefined,
    };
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
      safety: safety.hooks,
      userName: () => safety.profile().name,
      endPhrase: safety.endPhrase,
      onStarted: bindSafety,
      onOfferResponse(accept, text) {
        log("session.offer_response", {
          response:
            accept === undefined ? "unclear" : accept ? "accepted" : "declined",
          input: text === undefined ? "control" : "speech",
          text,
        });
      },
      send,
      onTransition: () => garage.publishContext(),
    });
    const following = createFollowing(send);
    const garage = createGarage(send, {
      observe: companion.observe,
      state: () => companion.snapshot().state,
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
      matchSemantic(text, signal) {
        // A resolved alert keeps the call live, and the phrase must still
        // work then; a call that ended safely or by request does not.
        const { endedAt, state } = companion.snapshot();
        if (
          (endedAt === undefined || state === "RESOLVED") &&
          client.voicePhase !== "ended"
        )
          return safety.matchSemantic(text, signal);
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
    return Object.assign(client, {
      send,
      log,
      companion,
      garage,
      following,
      actions,
      finishTool,
      clearVoice,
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
      .object({ resume: z.uuid().optional() })
      .safeParse(request?.query);
    const clientId = query.data?.resume ?? randomUUID();
    let client = clients.get(clientId);
    const resumed = Boolean(client);
    if (!client) {
      client = createClient();
      clients.set(clientId, client);
    }
    const { send, log, companion, garage, following, actions, finishTool } =
      client;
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
          if (onTranscript) onTranscript(clientId, parsed);
          else
            log("voice.transcript", {
              role: parsed.role,
              text: parsed.text,
              correction:
                parsed.role === "agent" && parsed.correction ? true : undefined,
            });
          safety.transcript(companion.snapshot().sessionId, parsed);
          if (parsed.role === "user") {
            companion.transcript(parsed.turnId, parsed.text);
            if (companion.voiceConnected()) following.transcript(parsed.text);
          }
          break;
        case "voice.state": {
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
          companion.voice(parsed);
          client.flushNotice();
          break;
        }
        case "vehicle.tool":
          log("vehicle.tool", { tool: parsed.id, action: parsed.action });
          break;
        case "session.offer_response":
          companion.respond(parsed.accept);
          break;
        case "session.end":
          if (parsed.id)
            finishTool(parsed.id, () => companion.endFromTool(parsed.reason));
          else companion.end(parsed.reason);
          break;
        case "session.contact_friend":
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
          following.reset();
          companion.reset();
          client.forgetSafety(id);
          client.clearVoice();
          break;
        }
        case "following.frame":
          following.observe(parsed);
          break;
        case "following.accept_detour":
          following.acceptDetour();
          break;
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
