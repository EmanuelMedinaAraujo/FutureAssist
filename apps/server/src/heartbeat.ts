import { randomUUID } from "node:crypto";
import {
  type ServerMessage,
  simulationInput,
  type VoiceTranscriptMessage,
  vehicleActions,
} from "@night-companion/shared";
import type { WebSocket } from "ws";
import { z } from "zod";
import { createGarage } from "./garage.js";
import { createVoiceActions } from "./voice-actions.js";

const HEARTBEAT_INTERVAL_MS = 5_000;

const transcriptFields = {
  type: z.literal("voice.transcript"),
  turnId: z.string().min(1).max(128),
  text: z.string().max(4096),
};

const clientMessage = z.union([
  simulationInput,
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
) {
  const clients = new Map<string, { socket: WebSocket; lastSeen: number }>();

  function send(socket: WebSocket, message: ServerMessage) {
    if (socket.readyState === socket.OPEN) socket.send(JSON.stringify(message));
  }

  const timer = setInterval(() => {
    for (const { socket } of clients.values()) {
      send(socket, { type: "heartbeat", timestamp: Date.now() });
    }
  }, HEARTBEAT_INTERVAL_MS);
  timer.unref();

  function track(socket: WebSocket) {
    const clientId = randomUUID();
    const client = { socket, lastSeen: Date.now() };
    clients.set(clientId, client);
    const garage = createGarage((message) => send(socket, message));
    const actions = createVoiceActions(
      (message) => send(socket, message),
      garage.apply,
    );

    socket.on("message", (data, isBinary) => {
      const parsed = isBinary ? undefined : parseMessage(data.toString());
      if (parsed?.type === "heartbeat") client.lastSeen = Date.now();
      else if (parsed?.type === "voice.transcript")
        onTranscript(clientId, parsed);
      else if (parsed?.type === "voice.state") {
        console.info("voice.state", { clientId, ...parsed });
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
