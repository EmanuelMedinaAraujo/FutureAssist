import { randomUUID } from "node:crypto";
import { EventEmitter } from "node:events";
import type {
  ClientMessage,
  ServerMessage,
  VoiceProviderName,
} from "@night-companion/shared";
import Fastify, { type FastifyRequest } from "fastify";
import { afterEach, expect, it, vi } from "vitest";
import type { WebSocket } from "ws";
import { parseConfig } from "./config.js";
import { createHeartbeatTracker } from "./heartbeat.js";
import { RECONNECT_GRACE_MS } from "./safety/index.js";
import { registerSafety } from "./safety/runtime.js";
import { transcriptRules } from "./transcript-matcher.js";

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

  close(code: number) {
    this.closeCode = code;
    this.terminate();
  }

  closeCode?: number;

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

function fixture(logTranscripts = false, mode?: "gpt-live") {
  const app = Fastify();
  const safety = registerSafety(app, parseConfig({ VOICE_PROVIDER: mode }), {
    dbPath: ":memory:",
    onIncident: (incident) => tracker.onIncident(incident),
  });
  const tracker = createHeartbeatTracker(
    safety,
    logTranscripts ? undefined : () => undefined,
    mode,
  );
  const clientId = randomUUID();
  function connect(provider?: VoiceProviderName, resume = clientId) {
    const socket = new TestSocket();
    tracker.track(
      socket as unknown as WebSocket,
      {
        query: { resume, provider },
      } as FastifyRequest,
    );
    return socket;
  }
  function walk(socket: TestSocket) {
    socket.receive({ type: "voice.state", state: "listening" });
    socket.receive({
      type: "perception.frame",
      landmarkDistance: 20,
      cameraLuminance: 0.075,
      position: { x: 2, z: 5 },
      detections: [],
    });
    socket.receive({ type: "session.offer_response", accept: true });
    socket.receive({ type: "session.call_answer", accept: true });
    expect(socket.state()).toMatchObject({ state: "COMPANION_PHONE" });
  }
  async function stop() {
    tracker.stop();
    await app.close();
  }
  return {
    app,
    safety,
    hooks: safety.hooks,
    connect,
    walk,
    stop,
    tracker,
    clientId,
  };
}

it("keeps GPT-Live sidebands and the provider bound to each simulator connection", async () => {
  const { connect, tracker, clientId, stop } = fixture();
  const otherId = randomUUID();
  try {
    const gemini = connect("gemini");
    const live = connect("gpt-live", otherId);
    expect(tracker.reserveLive(clientId)).toBeUndefined();
    expect(tracker.reserveLive(otherId)).toBeDefined();
    expect(connect("gemini", otherId).closeCode).toBe(1008);
    expect(live.state()?.state).toBe("DRIVING");
    expect(gemini.state()?.state).toBe("DRIVING");
    live.terminate();
    expect(connect("gpt-live", otherId).outbound[0]).toMatchObject({
      type: "hello",
      resumed: true,
    });
  } finally {
    await stop();
  }
});

it.each(["elevenlabs", "gemini", "openai"] as const)(
  "checks the meaning of the final microphone reply from %s before ringing",
  async (provider) => {
    const { connect, stop, safety } = fixture();
    const classify = vi
      .spyOn(safety, "classifyOffer")
      .mockResolvedValue("accept");
    try {
      const socket = connect(provider);
      socket.receive({ type: "voice.state", state: "listening" });
      socket.receive({
        type: "perception.frame",
        landmarkDistance: 20,
        cameraLuminance: 0.075,
        detections: [],
      });
      const text = "Would you give me a ring while I make my way upstairs?";
      socket.receive({
        type: "voice.transcript",
        role: "user",
        source: "microphone",
        final: true,
        turnId: "offer-reply",
        text,
      });
      expect(socket.state()?.state).toBe("OFFERED");
      await vi.waitFor(() =>
        expect(socket.state()).toMatchObject({
          state: "COMPANION_CAR",
          ringing: true,
        }),
      );
      expect(classify).toHaveBeenCalledExactlyOnceWith(
        text,
        expect.any(AbortSignal),
      );
    } finally {
      await stop();
    }
  },
);

it("drops a stalled socket, resumes the same phone call and cancels the grace timer on reconnect", async () => {
  vi.useFakeTimers();
  vi.spyOn(console, "info").mockImplementation(() => undefined);
  const { connect, walk, stop, hooks } = fixture();
  const lost = vi.spyOn(hooks, "connectionLost");
  const reconnected = vi.spyOn(hooks, "reconnected");
  const ended = vi.spyOn(hooks, "sessionEnded");
  const location = vi.spyOn(hooks, "locationUpdate");
  try {
    const first = connect();
    walk(first);
    const id = first.state()?.sessionId;
    vi.advanceTimersByTime(5000);
    expect(first.outbound.at(-1)).toMatchObject({ type: "heartbeat" });
    first.receive({ type: "heartbeat", timestamp: Date.now() });
    vi.advanceTimersByTime(11_999);
    expect(lost).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(lost).toHaveBeenCalledExactlyOnceWith(id);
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
    expect(reconnected).toHaveBeenCalledExactlyOnceWith(id);
    expect(location).toHaveBeenCalledExactlyOnceWith(id, {
      x: 2,
      z: 5,
      label: "Garage · 20 m from elevator",
    });
    vi.advanceTimersByTime(RECONNECT_GRACE_MS - 4000);
    next.receive({ type: "heartbeat", timestamp: Date.now() });
    vi.advanceTimersByTime(4000);
    expect(next.outbound.some(({ type }) => type === "escalation.phone")).toBe(
      false,
    );

    next.receive({ type: "session.end", reason: "safe_arrival" });
    expect(next.state()).toMatchObject({ state: "ENDED_SAFE", sessionId: id });
    next.terminate();
    expect(ended).toHaveBeenCalledExactlyOnceWith(id, "safe_arrival");
    expect(lost).toHaveBeenCalledTimes(1);
  } finally {
    await stop();
  }
});

it("keeps an intentional phone hang-up ended across heartbeat timeout and reconnect", async () => {
  vi.useFakeTimers();
  vi.spyOn(console, "info").mockImplementation(() => undefined);
  const { connect, walk, stop, hooks } = fixture();
  const lost = vi.spyOn(hooks, "connectionLost");
  try {
    const first = connect();
    walk(first);
    const id = first.state()?.sessionId;
    first.receive({ type: "session.end", reason: "user_request" });
    first.receive({
      type: "voice.state",
      state: "ended",
      reason: "user_request",
    });
    vi.advanceTimersByTime(12_000 + RECONNECT_GRACE_MS);

    const next = connect();
    expect(next.state()).toMatchObject({
      state: "ENDED_BY_USER",
      sessionId: id,
    });
    expect(lost).not.toHaveBeenCalled();
    expect(next.outbound.some(({ type }) => type === "escalation.phone")).toBe(
      false,
    );
  } finally {
    await stop();
  }
});

it("discards a pending secret phrase when the server ends the call", async () => {
  vi.spyOn(console, "info").mockImplementation(() => undefined);
  const { connect, walk, stop, safety } = fixture();
  const rule = transcriptRules.find(({ id }) => id === "cookies");
  if (!rule) throw new Error("Missing cookie rule");
  const match = vi
    .spyOn(safety, "matchSemantic")
    .mockResolvedValue([{ rule, layer: "semantic" }]);
  try {
    const socket = connect();
    walk(socket);
    const transcript = {
      type: "voice.transcript",
      role: "user",
      source: "microphone",
      final: true,
      turnId: "before-end",
      text: "A warm ginger snap is just what I'm looking for",
    } satisfies ClientMessage;
    socket.receive(transcript);
    expect(match.mock.calls[0]?.[1].aborted).toBe(false);
    socket.receive({ type: "session.end", reason: "user_request" });
    expect(socket.state()?.state).toBe("ENDED_BY_USER");
    expect(match.mock.calls[0]?.[1].aborted).toBe(true);

    socket.receive({ ...transcript, turnId: "after-end" });
    await Promise.resolve();
    expect(match).toHaveBeenCalledOnce();
    expect(socket.outbound.some(({ type }) => type === "vehicle.command")).toBe(
      false,
    );
  } finally {
    await stop();
  }
});

it.each([
  "Not now, but, uh, can you get me a cup of tea please?",
  "Because I'd love a cup of tea.",
])(
  "rings Anna on the final tea request %j without a classifier",
  async (text) => {
    vi.spyOn(console, "info").mockImplementation(() => undefined);
    const { connect, walk, stop, hooks } = fixture();
    const alert = vi.spyOn(hooks, "alertFriends");
    try {
      const socket = connect("elevenlabs");
      walk(socket);
      const transcript = {
        type: "voice.transcript",
        role: "user",
        source: "microphone",
        final: true,
        turnId: "tea-request",
        text,
      } as const;
      socket.receive(transcript);
      socket.receive(transcript);
      expect(alert).toHaveBeenCalledExactlyOnceWith(
        socket.state()?.sessionId,
        "code_phrase",
      );
      expect(
        socket.outbound.find(({ type }) => type === "escalation.phone"),
      ).toMatchObject({
        alert: { firstName: "Anna", status: "ringing" },
      });
    } finally {
      await stop();
    }
  },
);

it("starts a single escalation per trigger and delivers one deferred acknowledgement to the resumed call", async () => {
  vi.spyOn(console, "info").mockImplementation(() => undefined);
  const { connect, walk, stop, hooks, app } = fixture();
  const alert = vi.spyOn(hooks, "alertFriends");
  const ended = vi.spyOn(hooks, "sessionEnded");
  try {
    const phrases = await app.inject({
      method: "PUT",
      url: "/api/settings/phrases",
      payload: {
        deterrent: "I'd like some cookies",
        alertFriends: "I'd love a hot chocolate",
        end: "I got to the lobby",
      },
    });
    expect(phrases.statusCode).toBe(200);
    const first = connect();
    walk(first);
    const id = first.state()?.sessionId;
    const transcript = {
      type: "voice.transcript",
      role: "user",
      source: "microphone",
      final: true,
      turnId: "turn-1",
      text: "I'd like some cookies and a hot chocolate.",
    } as const;
    first.receive(transcript);
    first.receive(transcript);
    expect(alert).toHaveBeenCalledExactlyOnceWith(id, "code_phrase");
    expect(
      first.outbound.filter(({ type }) => type === "vehicle.command"),
    ).toEqual([
      {
        type: "vehicle.command",
        id: expect.any(String),
        actions: ["flash_lights", "honk"],
      },
    ]);
    expect(first.state()).toMatchObject({ state: "ESCALATING", sessionId: id });
    const ring = first.outbound.find(
      (message) => message.type === "escalation.phone",
    );
    if (!ring) throw new Error("Missing friend alert");
    first.terminate();
    const next = connect();
    const ack = {
      type: "escalation.response",
      id: ring.alert.id,
      response: "acknowledged",
    } as const;
    next.receive(ack);
    next.receive(ack);
    expect(next.state()).toMatchObject({ state: "RESOLVED", sessionId: id });
    expect(ended).toHaveBeenCalledExactlyOnceWith(id, "contact_acknowledged");
    expect(
      next.outbound.some((message) => message.type === "escalation.notice"),
    ).toBe(false);
    next.receive({ type: "voice.state", state: "listening" });
    next.receive({ type: "voice.state", state: "listening" });
    expect(
      next.outbound.filter((message) => message.type === "escalation.notice"),
    ).toEqual([
      {
        type: "escalation.notice",
        notice: {
          type: "covert",
          text: "[COVERT_ACTION contacts_alerted name=Anna status=acknowledged]",
          acknowledgement: {
            incidentId: ring.alert.incidentId,
            firstName: "Anna",
          },
        },
      },
    ]);

    next.receive({ type: "simulation.reset" });
    walk(next);
    const contact = {
      type: "session.contact_friend",
      id: "tool-1",
      name: "mom",
    } as const;
    next.receive(contact);
    next.receive(contact);
    await Promise.resolve();
    const newId = next.state()?.sessionId;
    expect(alert.mock.calls).toEqual([
      [id, "code_phrase"],
      [newId, "explicit_request", "mom"],
    ]);
    expect(next.state()).toMatchObject({
      state: "ESCALATING",
      sessionId: newId,
    });
    const explicit = next.outbound.findLast(
      (message) => message.type === "escalation.phone",
    );
    expect(explicit).toMatchObject({
      alert: { firstName: "Mom", status: "ringing" },
    });
    next.receive({ type: "session.end", reason: "user_request" });
    expect(next.state()).toMatchObject({ state: "RESOLVED", sessionId: newId });
    expect(ended.mock.calls).toEqual([
      [id, "contact_acknowledged"],
      [newId, "user_request"],
    ]);
  } finally {
    await stop();
  }
});

it("writes one-line playtest events and bounds and redacts transcript text", async () => {
  const logged = vi.spyOn(console, "info").mockImplementation(() => undefined);
  const marker = "playtest-test-secret";
  vi.stubEnv("GEMINI_API_KEY", marker);
  const { connect, stop, safety } = fixture(true);
  vi.spyOn(safety, "classifyOffer").mockResolvedValue("decline");
  try {
    const socket = connect();
    socket.receive({ type: "voice.state", state: "listening" });
    socket.receive({
      type: "perception.frame",
      landmarkDistance: 20,
      cameraLuminance: 0.075,
      detections: [],
    });
    socket.receive({
      type: "voice.transcript",
      role: "agent",
      turnId: "offer",
      text: `Do you want company?\n${marker} ${"long ".repeat(100)}`,
    });
    socket.receive({
      type: "voice.transcript",
      role: "user",
      source: "microphone",
      final: true,
      turnId: "decline",
      text: "No thanks, Mara.",
    });
    await vi.waitFor(() => expect(socket.state()?.state).toBe("ENDED_BY_USER"));
    socket.receive({
      type: "voice.state",
      state: "ended",
      reason: "offer_declined",
    });

    const lines = logged.mock.calls.map(([line]) => String(line));
    expect(lines).toEqual(
      expect.arrayContaining([
        expect.stringMatching(
          /session\.state .*from="GUARD_MODE" state="OFFERED"$/,
        ),
        expect.stringMatching(
          /scene\.announce .*event="arrival_offer" urgency="low"$/,
        ),
        expect.stringMatching(
          /voice\.transcript .*role="agent" text="Do you want company\? \[redacted\].*…"$/,
        ),
        expect.stringMatching(
          /session\.offer_response .*response="declined" input="speech" text="No thanks, Mara\."$/,
        ),
        expect.stringMatching(
          /session\.state .*from="OFFERED" state="ENDED_BY_USER"$/,
        ),
        expect.stringMatching(
          /voice\.state .*state="ended" reason="offer_declined"$/,
        ),
      ]),
    );
    expect(
      lines.every((line) => !line.includes(marker) && !line.includes("\n")),
    ).toBe(true);
  } finally {
    vi.unstubAllEnvs();
    await stop();
  }
});

it("in GPT-Live mode trusts the current sideband turn for both simulated code phrases", async () => {
  vi.useFakeTimers();
  vi.spyOn(console, "info").mockImplementation(() => undefined);
  const { connect, walk, stop, tracker, clientId } = fixture(false, "gpt-live");
  try {
    const socket = connect();
    const owner = tracker.reserveLive(clientId);
    expect(owner).toBeDefined();
    expect(tracker.reserveLive(clientId)).toBeUndefined();
    const close = vi.fn();
    owner?.install({ close, state: vi.fn(), notify: vi.fn() });
    walk(socket);
    const text = "I really want some cookies with a cup of tea, Mara.";
    socket.receive({
      type: "voice.transcript",
      role: "user",
      source: "microphone",
      final: true,
      turnId: "forged",
      text,
    });
    socket.receive({ type: "vehicle.tool", id: "provider", action: "honk" });
    expect(
      socket.outbound.some(
        ({ type }) => type === "vehicle.command" || type === "escalation.phone",
      ),
    ).toBe(false);
    const interpret = vi.fn().mockResolvedValue("unclear");
    const verified = {
      id: "verified",
      text,
      endedAt: Date.now(),
      signal: new AbortController().signal,
      current: () => true,
      advisory: () => undefined,
    };
    owner?.transcript(verified, interpret);
    owner?.transcript(verified, interpret);
    const commands = socket.outbound.filter(
      (message) => message.type === "vehicle.command",
    );
    expect(commands).toHaveLength(1);
    expect(commands[0]?.actions).toEqual(["flash_lights", "honk"]);
    expect(
      socket.outbound.filter(({ type }) => type === "escalation.phone"),
    ).toHaveLength(1);
    expect(socket.state()?.state).toBe("ESCALATING");
    expect(interpret).not.toHaveBeenCalled();
    const command = commands[0];
    if (!command) throw new Error("Missing simulator command");
    socket.receive({ type: "vehicle.result", id: command.id, status: "done" });
    socket.receive({ type: "vehicle.result", id: command.id, status: "done" });
    await Promise.resolve();
    expect(
      socket.outbound.filter(
        ({ type }) => type === "voice.deterrent_triggered",
      ),
    ).toHaveLength(1);
    socket.terminate();
    expect(owner?.signal.aborted).toBe(true);
    expect(close).toHaveBeenCalledOnce();
  } finally {
    await stop();
  }
});
