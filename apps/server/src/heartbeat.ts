import { randomUUID } from "node:crypto";
import {
  type ServerMessage,
  simulationInput,
  type VoiceTranscriptMessage,
  vehicleActions,
} from "@night-companion/shared";
import type { FastifyRequest } from "fastify";
import type { WebSocket } from "ws";
import { z } from "zod";
import { createGarage } from "./garage.js";
import { createDashboardSafety } from "./safety/dashboard.js";
import { escalationInput, type SafetyRuntime } from "./safety/runtime.js";
import { createVoiceActions } from "./voice-actions.js";

const HEARTBEAT_INTERVAL_MS = 5_000;
const HEARTBEAT_EXPIRY_MS = 2 * HEARTBEAT_INTERVAL_MS;
const dashboardQuery = z.object({ dashboard: z.uuid() });

const transcriptFields = {
  type: z.literal("voice.transcript"),
  turnId: z.string().min(1).max(128),
  text: z.string().max(4096),
};

const clientMessage = z.union([
  simulationInput,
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
  onTranscript?: (clientId: string, transcript: VoiceTranscriptMessage) => void,
  safety?: SafetyRuntime,
) {
  const attachSafety = safety && createDashboardSafety(safety);
  const clients = new Map<string, { socket: WebSocket; lastSeen: number }>();

  function send(socket: WebSocket, message: ServerMessage) {
    if (socket.readyState === socket.OPEN) socket.send(JSON.stringify(message));
  }

  const timer = setInterval(() => {
    const now = Date.now();
    for (const { socket, lastSeen } of clients.values()) {
      if (now - lastSeen >= HEARTBEAT_EXPIRY_MS) socket.terminate();
      else send(socket, { type: "heartbeat", timestamp: now });
    }
  }, HEARTBEAT_INTERVAL_MS);
  timer.unref();

  function track(socket: WebSocket, request: FastifyRequest) {
    const clientId = randomUUID();
    const client = { socket, lastSeen: Date.now() };
    clients.set(clientId, client);
    const garage = createGarage((message) => send(socket, message));
    const dashboard =
      dashboardQuery.safeParse(request.query).data?.dashboard ?? clientId;
    const lifecycle = attachSafety?.(dashboard, (message) =>
      send(socket, message),
    );
    const actions = createVoiceActions(
      (message) => send(socket, message),
      garage.apply,
      {
        match: safety?.matchTranscript,
        alertFriends: lifecycle?.alertOnPhrase,
      },
    );

    socket.on("message", (data, isBinary) => {
      const parsed = isBinary ? undefined : parseMessage(data.toString());
      if (parsed?.type === "heartbeat") client.lastSeen = Date.now();
      else if (parsed?.type === "voice.transcript")
        onTranscript?.(clientId, parsed);
      else if (parsed?.type === "voice.state") {
        if (parsed.state === "connecting" || parsed.state === "ended")
          actions.clear();
      } else if (!parsed) {
        send(socket, {
          type: "error",
          code: "invalid_message",
          message: "Invalid client message.",
        });
      }
      if (parsed) {
        lifecycle?.handle(parsed);
        actions.handle(parsed);
        if (
          parsed.type === "perception.frame" ||
          parsed.type === "vehicle.set" ||
          parsed.type === "simulation.reset" ||
          parsed.type === "simulation.deterrent" ||
          parsed.type === "simulation.drop"
        )
          garage.handle(parsed);
      }
    });
    socket.once("close", () => {
      lifecycle?.disconnect();
      garage.dispose();
      actions.clear();
      clients.delete(clientId);
    });
    send(socket, {
      type: "hello",
      clientId,
      heartbeatIntervalMs: HEARTBEAT_INTERVAL_MS,
    });
  }

  return {
    track,
    lastSeen: (clientId: string) => clients.get(clientId)?.lastSeen,
    stop: () => clearInterval(timer),
  };
}

function parseMessage(raw: string) {
  try {
    return clientMessage.safeParse(JSON.parse(raw)).data;
  } catch {
    return undefined;
  }
}
