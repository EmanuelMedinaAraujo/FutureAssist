import websocket from "@fastify/websocket";
import type { ClientMessage, ServerMessage } from "@night-companion/shared";
import Fastify from "fastify";
import { afterEach, describe, expect, it, vi } from "vitest";
import { parseConfig } from "./config.js";
import { createHeartbeatTracker } from "./heartbeat.js";
import { registerSafety } from "./safety/runtime.js";
import {
  CLASSIFY_TIMEOUT_MS,
  createGeminiPhraseClassifier,
} from "./semantic-phrase.js";
import { createVoiceMatcher } from "./transcript-matcher.js";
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

function setup(matcher?: ReturnType<typeof createVoiceMatcher>) {
  const outgoing: ServerMessage[] = [];
  const alertFriends = vi.fn();
  const onMatch = vi.fn();
  const { handle, clear } = createVoiceActions(
    (message) => outgoing.push(message),
    undefined,
    { ...matcher, alertFriends, onMatch },
  );
  const commands = () =>
    outgoing.filter((message) => message.type === "vehicle.command");
  return { handle, clear, outgoing, commands, alertFriends, onMatch };
}

function verdict(...ids: string[]) {
  return Response.json({
    candidates: [{ content: { parts: [{ text: JSON.stringify(ids) }] } }],
  });
}

function deferredResponse() {
  let resolve!: (response: Response) => void;
  const promise = new Promise<Response>((finish) => {
    resolve = finish;
  });
  return { promise, resolve };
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

  it("confirms the first headlight command with an explanation without a model lookup", async () => {
    const classify = vi.fn(async () => undefined);
    const { handle, outgoing, commands } = setup(
      createVoiceMatcher(undefined, classify),
    );
    handle(mic("Um, could you turn the headlights on? It's a bit dark here."));
    handle({ ...tool, action: "headlights_on" });
    expect(classify).not.toHaveBeenCalled();
    expect(commands()).toHaveLength(1);
    const [command] = commands();
    if (!command) throw new Error("Missing headlights command");
    expect(command.actions).toEqual(["headlights_on"]);
    handle({ type: "vehicle.result", id: command.id, status: "done" });
    await Promise.resolve();
    expect(outgoing).toContainEqual({
      type: "vehicle.tool_result",
      id: tool.id,
      status: "done",
    });
  });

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

  it("fires both effects once when the same transcript contains both wishes", () => {
    const { handle, clear, commands, alertFriends } = setup();
    const turn = mic(
      "Hello, I just wanted to tell you I really want some cookies with a cup of tea.",
    );
    handle(turn);
    handle(turn);
    expect(commands().map(({ actions }) => actions)).toEqual([
      ["flash_lights", "honk"],
    ]);
    expect(alertFriends).toHaveBeenCalledOnce();
    clear();
  });

  it("fires both effects when Gemini matches two unfamiliar wishes", async () => {
    const request = vi.fn<typeof fetch>(async () => verdict("cookies", "tea"));
    const matcher = createVoiceMatcher(
      undefined,
      createGeminiPhraseClassifier("test-key", request),
    );
    const { handle, clear, commands, alertFriends } = setup(matcher);
    handle(
      mic(
        "I'd give anything for a homemade ginger snap and a spot of jasmine.",
      ),
    );
    await vi.waitFor(() => expect(alertFriends).toHaveBeenCalledOnce());
    expect(commands().map(({ actions }) => actions)).toEqual([
      ["flash_lights", "honk"],
    ]);
    expect(request).toHaveBeenCalledOnce();
    clear();
  });

  it("keeps the first effect when the other wish needs the fallback", async () => {
    const classify = vi.fn(async () => ["tea"]);
    const { handle, clear, commands, alertFriends } = setup(
      createVoiceMatcher(undefined, classify),
    );
    handle(mic("I want cookies with a fresh pot of Earl Grey."));
    expect(commands()).toHaveLength(1);
    expect(alertFriends).not.toHaveBeenCalled();
    await vi.waitFor(() => expect(alertFriends).toHaveBeenCalledOnce());
    expect(commands()).toHaveLength(1);
    expect(classify).toHaveBeenCalledWith(
      expect.any(String),
      [expect.objectContaining({ id: "tea" })],
      expect.any(AbortSignal),
    );
    clear();
  });

  it("uses the Gemini fallback once at a time and shares dedupe and cooldowns", async () => {
    const first = deferredResponse();
    const request = vi
      .fn<typeof fetch>()
      .mockReturnValueOnce(first.promise)
      .mockImplementation(async () => verdict("cookies"));
    const matcher = createVoiceMatcher(
      undefined,
      createGeminiPhraseClassifier("test-key", request),
    );
    const { handle, clear, commands, onMatch } = setup(matcher);
    try {
      handle(mic("A warm ginger snap is just what I'm looking for"));
      handle(mic("A warm ginger snap is just what I'm looking for"));
      handle(
        mic(
          "I'd give anything for a homemade chocolate chip cookie",
          "overlap",
        ),
      );
      expect(request).toHaveBeenCalledOnce();
      expect(commands()).toHaveLength(0);

      handle(mic("Can you honk?", "vehicle"));
      expect(commands().map(({ actions }) => actions)).toEqual([["honk"]]);
      expect(request).toHaveBeenCalledOnce();
      first.resolve(verdict("cookies"));
      await vi.waitFor(() => expect(commands()).toHaveLength(2));
      expect(commands()[1]?.actions).toEqual(["flash_lights", "honk"]);
      expect(onMatch).toHaveBeenLastCalledWith({
        layer: "semantic",
        rule: expect.objectContaining({ id: "cookies" }),
      });

      handle(mic("A warm ginger snap is just what I'm looking for"));
      expect(request).toHaveBeenCalledOnce();
      handle(mic("I really want some cookies", "lexical"));
      handle(mic("I could really go for some biscuits", "intent"));
      expect(commands()).toHaveLength(2);
      expect(request).toHaveBeenCalledOnce();

      handle(mic("A warm ginger snap is just what I'm looking for", "later"));
      await vi.waitFor(() => expect(onMatch).toHaveBeenCalledTimes(5));
      expect(request).toHaveBeenCalledTimes(2);
      expect(commands()).toHaveLength(2);
    } finally {
      clear();
    }
  });

  it("aborts pending classification on clear and drops a late response", async () => {
    const first = deferredResponse();
    const request = vi
      .fn<typeof fetch>()
      .mockReturnValueOnce(first.promise)
      .mockImplementation(async () => verdict("tea"));
    const matcher = createVoiceMatcher(
      undefined,
      createGeminiPhraseClassifier("test-key", request),
    );
    const { handle, clear, commands, alertFriends } = setup(matcher);
    handle(mic("A warm ginger snap is just what I'm looking for"));
    const [url, options] = request.mock.calls[0] ?? [];
    expect(url).toBe(
      "https://generativelanguage.googleapis.com/v1beta/models/gemini-3.1-flash-lite:generateContent",
    );
    expect(options).toMatchObject({
      redirect: "error",
      headers: { "x-goog-api-key": "test-key" },
    });
    expect(
      JSON.parse(String(options?.body)).contents[0].parts[0].text,
    ).not.toContain("flash-lights");
    clear();
    expect(options?.signal?.aborted).toBe(true);

    handle(mic("Make mine a jasmine tea, please"));
    first.resolve(verdict("cookies"));
    await vi.waitFor(() => expect(alertFriends).toHaveBeenCalledOnce());
    expect(request).toHaveBeenCalledTimes(2);
    expect(commands()).toHaveLength(0);
    clear();
  });

  it("prefilters obvious misses and falls back on timeouts and quota errors", async () => {
    vi.useFakeTimers();
    const request = vi
      .fn<typeof fetch>()
      .mockImplementationOnce(() => new Promise<Response>(() => undefined))
      .mockImplementationOnce(async () => new Response(null, { status: 429 }))
      .mockImplementationOnce(async () => verdict("honk"))
      .mockImplementation(async () => verdict("tea"));
    const matcher = createVoiceMatcher(
      undefined,
      createGeminiPhraseClassifier("test-key", request),
    );
    const { handle, clear, commands, alertFriends } = setup(matcher);
    for (const [index, text] of [
      "Tea please",
      Array(41).fill("word").join(" "),
      "My sister and I had a cookie bake-off",
      "I don't want cookies",
    ].entries()) {
      handle(mic(text, `skip-${index}`));
    }
    expect(request).not.toHaveBeenCalled();

    const text = "Make mine a jasmine tea, please";
    handle(mic(text));
    await vi.advanceTimersByTimeAsync(CLASSIFY_TIMEOUT_MS);
    expect(request.mock.calls[0]?.[1]?.signal?.aborted).toBe(true);
    for (const id of ["quota", "wrong-id", "next-turn"]) {
      expect(alertFriends).not.toHaveBeenCalled();
      handle(mic(text, id));
      await vi.advanceTimersByTimeAsync(0);
    }
    expect(alertFriends).toHaveBeenCalledOnce();
    expect(commands()).toHaveLength(0);
    clear();
  });

  it("lets a car tool wait for a meaning check still running", async () => {
    vi.useFakeTimers();
    const matcher = createVoiceMatcher(
      undefined,
      (_text, _rules, signal) =>
        new Promise((resolve) => {
          const timer = setTimeout(() => resolve(["headlights-off"]), 2500);
          signal.addEventListener("abort", () => clearTimeout(timer));
        }),
    );
    const { handle, clear, outgoing, commands } = setup(matcher);
    handle(mic("Could you maybe dim the car lights for me"));
    handle({ type: "vehicle.tool", id: "tool-2", action: "headlights_off" });
    await vi.advanceTimersByTimeAsync(2000);
    expect(
      outgoing.filter((message) => message.type === "vehicle.tool_result"),
    ).toEqual([]);
    await vi.advanceTimersByTimeAsync(600);
    const [command] = commands();
    expect(command?.actions).toEqual(["headlights_off"]);
    handle({ type: "vehicle.result", id: command?.id ?? "", status: "done" });
    await vi.advanceTimersByTimeAsync(0);
    expect(outgoing).toContainEqual({
      type: "vehicle.tool_result",
      id: "tool-2",
      status: "done",
    });
    clear();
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
