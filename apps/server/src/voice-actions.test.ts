import websocket from "@fastify/websocket";
import type { ClientMessage, ServerMessage } from "@night-companion/shared";
import Fastify from "fastify";
import { afterEach, describe, expect, it, vi } from "vitest";
import { parseConfig } from "./config.js";
import { createHeartbeatTracker } from "./heartbeat.js";
import { registerSafety } from "./safety/runtime.js";
import { createVoiceActions } from "./voice-actions.js";

const mic = (text: string, turnId = "turn-1") =>
  ({
    type: "voice.transcript",
    role: "user",
    source: "microphone",
    final: true,
    turnId,
    text,
  }) satisfies ClientMessage;

const tool = {
  type: "vehicle.tool",
  id: "tool-1",
  action: "flash_lights",
} satisfies ClientMessage;

function setup() {
  const outgoing: ServerMessage[] = [];
  const alertFriends = vi.fn();
  const { handle, clear } = createVoiceActions(
    (message) => outgoing.push(message),
    undefined,
    { alertFriends },
  );
  const commands = () =>
    outgoing.filter((message) => message.type === "vehicle.command");
  return { handle, clear, outgoing, commands, alertFriends };
}

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("voice actions", () => {
  it.each([true, false])(
    "shares the browser result with a tool call (tool first: %s)",
    async (early) => {
      const { handle, outgoing, commands } = setup();
      if (early) handle(tool);
      expect(outgoing).toEqual([]);
      handle(mic("Mara, please flash my lights."));
      if (!early) handle(tool);
      handle(mic("Mara, please flash my lights."));
      handle(tool);
      const [command] = commands();
      expect(outgoing).toEqual([
        {
          type: "vehicle.command",
          id: expect.any(String),
          actions: ["flash_lights"],
        },
      ]);
      if (!command) throw new Error("Missing command");
      handle({ type: "vehicle.result", id: command.id, status: "done" });
      await Promise.resolve();
      expect(outgoing).toEqual([
        command,
        { type: "voice.action_result", action: "flash_lights", status: "done" },
        { type: "vehicle.tool_result", id: "tool-1", status: "done" },
      ]);
      handle({ ...tool, id: "tool-2" });
      await Promise.resolve();
      expect(outgoing.at(-1)).toEqual({
        type: "vehicle.tool_result",
        id: "tool-2",
        status: "done",
      });
      expect(commands()).toHaveLength(1);
    },
  );

  it("keeps explicit cooldowns per rule and allows a later fresh request", async () => {
    vi.useFakeTimers();
    const { handle, clear, commands } = setup();
    handle(mic("flash my lights"));
    handle(mic("flash the lights", "turn-2"));
    handle(mic("honk", "turn-3"));
    expect(commands().map(({ actions }) => actions)).toEqual([
      ["flash_lights"],
      ["honk"],
    ]);
    await vi.advanceTimersByTimeAsync(2500);
    handle(mic("flash my lights"));
    expect(commands()).toHaveLength(2);
    handle(mic("flash my lights", "turn-4"));
    expect(commands()).toHaveLength(3);
    clear();
  });

  it("denies unpaired tools and a command that the browser never confirms", async () => {
    vi.useFakeTimers();
    const { handle, outgoing } = setup();
    handle(tool);
    await vi.advanceTimersByTimeAsync(1500);
    expect(outgoing).toEqual([
      { type: "vehicle.tool_result", id: tool.id, status: "denied" },
    ]);
    handle(mic("flash my lights"));
    await vi.advanceTimersByTimeAsync(3000);
    expect(outgoing.at(-1)).toEqual({
      type: "voice.action_result",
      action: "flash_lights",
      status: "denied",
    });
  });

  it("requests simulated escalation and delivers a covert deterrent only after both effects", async () => {
    const { handle, outgoing, commands, alertFriends } = setup();
    handle(mic("I really want some cookies"));
    handle(mic("I really want some cookie", "turn-2"));
    handle(tool);
    const [command] = commands();
    expect(outgoing).toEqual([
      {
        type: "vehicle.command",
        id: expect.any(String),
        actions: ["flash_lights", "honk"],
      },
    ]);
    if (!command) throw new Error("Missing deterrent");
    handle({ type: "vehicle.result", id: command.id, status: "done" });
    await Promise.resolve();
    expect(outgoing.slice(1)).toEqual([
      { type: "voice.deterrent_triggered" },
      { type: "vehicle.tool_result", id: tool.id, status: "done" },
    ]);
    handle(mic("I'd love a cup of tea.", "turn-3"));
    handle(mic("I would love a cup of tea", "turn-4"));
    expect(outgoing).toHaveLength(3);
    expect(alertFriends).toHaveBeenCalledOnce();
  });

  it("accepts only final microphone user transcripts on the app WebSocket", async () => {
    const app = Fastify();
    const safety = registerSafety(app, parseConfig({}), { dbPath: ":memory:" });
    const tracker = createHeartbeatTracker(safety, () => undefined);
    await app.register(websocket);
    app.get("/ws", { websocket: true }, tracker.track);
    const outgoing: ServerMessage[] = [];
    const url = await app.listen({ port: 0, host: "127.0.0.1" });
    const socket = new WebSocket(`${url.replace(/^http/, "ws")}/ws`);
    socket.addEventListener("message", ({ data }) =>
      outgoing.push(JSON.parse(data)),
    );
    try {
      await vi.waitFor(() => expect(socket.readyState).toBe(WebSocket.OPEN));
      for (const transcript of [
        { ...mic("flash my lights"), source: "injected" },
        { ...mic("flash my lights"), final: false },
        {
          type: "voice.transcript",
          role: "agent",
          text: "flash my lights",
          turnId: "turn-1",
        },
        { type: "tool.result", text: "flash my lights" },
      ])
        socket.send(JSON.stringify(transcript));
      socket.send(JSON.stringify(mic("can you honk")));
      await vi.waitFor(() => {
        expect(outgoing.map(({ type }) => type)).toEqual([
          "hello",
          "session.state",
          "error",
          "error",
          "error",
          "vehicle.command",
        ]);
      });
      const command = outgoing.at(-1);
      if (command?.type !== "vehicle.command")
        throw new Error("Missing command");
      expect(command.actions).toEqual(["honk"]);
      socket.send(
        JSON.stringify({
          type: "vehicle.result",
          id: command.id,
          status: "denied",
        }),
      );
      await vi.waitFor(() =>
        expect(outgoing.at(-1)).toEqual({
          type: "voice.action_result",
          action: "honk",
          status: "denied",
        }),
      );
    } finally {
      socket.close();
      tracker.stop();
      await app.close();
    }
  });
});
