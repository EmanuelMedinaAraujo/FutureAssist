import { randomUUID } from "node:crypto";
import { EventEmitter } from "node:events";
import type {
  ClientMessage,
  SafetyHooks,
  ServerMessage,
} from "@night-companion/shared";
import type { FastifyRequest } from "fastify";
import { afterEach, expect, it, vi } from "vitest";
import type { WebSocket } from "ws";
import { createHeartbeatTracker } from "./heartbeat.js";

class TestSocket extends EventEmitter {
  readonly OPEN = 1;
  readyState = this.OPEN;
  outbound: ServerMessage[] = [];

  send(raw: string) {
    this.outbound.push(JSON.parse(raw));
  }

  terminate() {
    this.readyState = 3;
    this.emit("close");
  }

  receive(message: ClientMessage) {
    this.emit("message", Buffer.from(JSON.stringify(message)), false);
  }

  state() {
    return this.outbound.findLast(
      (message) => message.type === "session.state",
    );
  }
}

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

it("drops a stalled socket, resumes the same phone call, and forwards both friend triggers once", () => {
  vi.useFakeTimers();
  vi.spyOn(console, "info").mockImplementation(() => undefined);
  const safety = {
    sessionStarted: vi.fn(),
    sessionEnded: vi.fn(),
    connectionLost: vi.fn(),
    reconnected: vi.fn(),
    silenceUnanswered: vi.fn(),
    alertFriends: vi.fn(),
    locationUpdate: vi.fn(),
  } satisfies SafetyHooks;
  const tracker = createHeartbeatTracker(() => undefined, safety);
  const request = { query: { resume: randomUUID() } } as FastifyRequest;
  function connect() {
    const socket = new TestSocket();
    tracker.track(socket as unknown as WebSocket, request);
    return socket;
  }
  try {
    const first = connect();
    first.receive({ type: "voice.state", state: "listening" });
    first.receive({
      type: "perception.frame",
      landmarkDistance: 20,
      cameraLuminance: 0.075,
      detections: [],
    });
    first.receive({ type: "session.offer_response", accept: true });
    first.receive({ type: "vehicle.set", patch: { driverDoor: "open" } });
    expect(first.state()).toMatchObject({ state: "COMPANION_PHONE" });
    const id = first.state()?.sessionId;
    vi.advanceTimersByTime(5000);
    expect(first.outbound.at(-1)).toMatchObject({ type: "heartbeat" });
    first.receive({ type: "heartbeat", timestamp: Date.now() });
    vi.advanceTimersByTime(11_999);
    expect(safety.connectionLost).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(safety.connectionLost).toHaveBeenCalledExactlyOnceWith(id);
    expect(first.readyState).toBe(3);

    const next = connect();
    expect(next.state()).toMatchObject({ state: "DROPPED", sessionId: id });
    next.receive({ type: "voice.state", state: "listening" });
    expect(next.state()).toMatchObject({
      state: "COMPANION_PHONE",
      sessionId: id,
    });
    expect(next.outbound).toContainEqual({
      type: "session.event",
      event: "reconnected",
    });
    expect(safety.reconnected).toHaveBeenCalledExactlyOnceWith(id);

    next.receive({
      type: "voice.transcript",
      role: "user",
      source: "microphone",
      final: true,
      turnId: "turn-1",
      text: "I'd love a cup of tea.",
    });
    const contact = {
      type: "session.contact_friend",
      id: "tool-1",
      name: "Anna",
    } as const;
    next.receive(contact);
    next.receive(contact);
    expect(safety.alertFriends.mock.calls).toEqual([
      [id, "code_phrase"],
      [id, "explicit_request"],
    ]);
    next.receive({ type: "session.end", reason: "safe_arrival" });
    expect(next.state()).toMatchObject({ state: "ENDED_SAFE", sessionId: id });
    next.terminate();
    expect(safety.sessionEnded).toHaveBeenCalledExactlyOnceWith(
      id,
      "safe_arrival",
    );
    expect(safety.connectionLost).toHaveBeenCalledTimes(1);
  } finally {
    tracker.stop();
  }
});
