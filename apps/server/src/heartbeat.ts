import { randomUUID } from "node:crypto";
import {
  type SafetyHooks,
  type ServerMessage,
  sessionInput,
  simulationInput,
  type VoiceTranscriptMessage,
  vehicleActions,
} from "@night-companion/shared";
import type { FastifyRequest } from "fastify";
import type { WebSocket } from "ws";
import { z } from "zod";
import { createCompanionSession, loggingSafety } from "./companion-session.js";
import profile from "./demo-profile.json" with { type: "json" };
import { createGarage } from "./garage.js";
import { createVoiceActions } from "./voice-actions.js";

const HEARTBEAT_INTERVAL_MS = 5_000;
const HEARTBEAT_TIMEOUT_MS = 2 * HEARTBEAT_INTERVAL_MS + 2_000;
const DISCONNECTED_RETENTION_MS = 5 * 60_000;
const contacts = profile.contacts
  .split(",")
  .map((name) => name.trim().toLowerCase());

const transcriptFields = {
  type: z.literal("voice.transcript"),
  turnId: z.string().min(1).max(128),
  text: z.string().max(4096),
};

const clientMessage = z.union([
  simulationInput,
  sessionInput,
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
  onTranscript = (clientId: string, transcript: VoiceTranscriptMessage) => {
    console.info("voice.transcript", { clientId, ...transcript });
  },
  safety: SafetyHooks = loggingSafety,
) {
  function createClient() {
    const client = {
      socket: undefined as WebSocket | undefined,
      lastSeen: Date.now(),
      heartbeatAt: Date.now() + HEARTBEAT_INTERVAL_MS,
      disconnectedAt: undefined as number | undefined,
    };
    const send = (message: ServerMessage) => {
      const { socket } = client;
      if (socket && socket.readyState === socket.OPEN)
        socket.send(JSON.stringify(message));
    };
    const companion = createCompanionSession({
      safety,
      send,
      onTransition: () => garage.publishContext(),
    });
    const garage = createGarage(send, {
      observe: companion.observe,
      state: () => companion.snapshot().state,
    });
    const actions = createVoiceActions(send, garage.apply, () => {
      companion.alertFriends("code_phrase");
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
      companion,
      garage,
      actions,
      finishTool,
      clearVoice,
    });
  }

  const clients = new Map<string, ReturnType<typeof createClient>>();

  function detach(client: ReturnType<typeof createClient>, socket: WebSocket) {
    if (client.socket !== socket) return;
    client.socket = undefined;
    client.disconnectedAt = Date.now();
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
        now - client.disconnectedAt >= DISCONNECTED_RETENTION_MS
      ) {
        client.garage.dispose();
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
    const { send, companion, garage, actions, finishTool } = client;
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
          onTranscript(clientId, parsed);
          if (parsed.role === "user")
            companion.transcript(parsed.turnId, parsed.text);
          break;
        case "voice.state":
          console.info("voice.state", { clientId, ...parsed });
          if (parsed.state === "connecting" || parsed.state === "ended")
            client.clearVoice();
          companion.voice(parsed);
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
            if (!contacts.includes(parsed.name.trim().toLowerCase()))
              return false;
            companion.alertFriends("explicit_request");
            return true;
          });
          break;
        case "simulation.reset":
          garage.handle(parsed);
          companion.reset();
          break;
        case "perception.frame":
        case "vehicle.set":
        case "simulation.deterrent":
        case "simulation.drop":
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
      garage.publish();
      garage.publishContext(true);
    }
  }

  return {
    track,
    lastSeen: (clientId: string) => clients.get(clientId)?.lastSeen,
    resolveSession(sessionId: string) {
      for (const { companion } of clients.values())
        if (companion.snapshot().sessionId === sessionId)
          return companion.resolve();
      return false;
    },
    stop() {
      clearInterval(timer);
      for (const client of clients.values()) {
        client.garage.dispose();
        client.clearVoice();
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
