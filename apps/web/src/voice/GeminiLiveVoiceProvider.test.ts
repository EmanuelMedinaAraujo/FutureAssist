import {
  agentConfig,
  formatAnnouncement,
  type VoiceSession,
} from "@night-companion/shared";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { GeminiLiveAudio } from "./GeminiLiveAudio";
import { GeminiLiveVoiceProvider } from "./GeminiLiveVoiceProvider";

const arrival = { type: "arrival_offer" } as const;
const approach = {
  type: "approach",
  distance_m: 5,
  direction: "ahead_right",
  behaviour: "closing quickly",
} as const;

async function connected() {
  const sent: Record<string, unknown>[] = [];
  const socket = {
    readyState: WebSocket.OPEN,
    bufferedAmount: 0,
    onopen: null as (() => void) | null,
    onmessage: null as ((event: { data: string }) => void) | null,
    close: vi.fn(),
    send: (text: string) => sent.push(JSON.parse(text)),
  };
  const emit = (message: object) =>
    socket.onmessage?.({ data: JSON.stringify(message) });
  let drain: () => void = () => undefined;
  const audio = {
    playing: false,
    start: vi.fn<GeminiLiveAudio["start"]>(async () => undefined),
    play: vi.fn(() => {
      audio.playing = true;
    }),
    flush: vi.fn(() => {
      audio.playing = false;
    }),
    setMuted: vi.fn(),
    close: vi.fn(async () => undefined),
  };
  const openSocket = vi.fn(() => socket as unknown as WebSocket);
  const provider = new GeminiLiveVoiceProvider(openSocket, (onDrain) => {
    drain = () => {
      audio.playing = false;
      onDrain();
    };
    return audio;
  });
  const session = {
    credentials: {
      provider: "gemini",
      token: "auth_tokens/live-token",
      model: "gemini-4-live",
      voice: "Sulafat",
      systemPrompt: "You are Mara.",
      tools: agentConfig.tools,
      newSessionExpireTime: "2026-12-05T00:01:00Z",
      dynamicVariables: {
        user_name: "Lena",
        car_name: "Car",
        location_description: "",
        memories: "",
        contacts: "",
        end_phrase_hint: "",
      },
    },
    onEvent: vi.fn<VoiceSession["onEvent"]>(),
    handleTool: vi.fn<VoiceSession["handleTool"]>(
      async () => '{"status":"done"}',
    ),
  } satisfies VoiceSession;

  const setup = provider.connect(session);
  socket.onopen?.();
  expect(openSocket).toHaveBeenCalledWith(
    expect.stringMatching(
      /BidiGenerateContentConstrained\?access_token=auth_tokens%2Flive-token$/,
    ),
  );
  expect(sent.shift()).toMatchObject({
    setup: {
      model: "models/gemini-4-live",
      systemInstruction: { parts: [{ text: "You are Mara." }] },
    },
  });
  emit({ setupComplete: {} });
  await setup;
  return { provider, emit, sent, audio, socket, session, drain };
}

function textTurn(text: string, turnComplete: boolean) {
  return {
    clientContent: {
      turns: [{ role: "user", parts: [{ text }] }],
      turnComplete,
    },
  };
}

const audioPart = {
  inlineData: { data: "AAAA", mimeType: "audio/pcm;rate=24000" },
};

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe("Gemini Live browser adapter", () => {
  it("assembles one final microphone transcript per speech turn and preserves output deltas", async () => {
    const { provider, emit, session, sent } = await connected();
    provider.injectContext("[CONTEXT] A quiet garage");
    expect(sent).toEqual([textTurn("[CONTEXT] A quiet garage", false)]);

    emit({ voiceActivity: { type: "ACTIVITY_START" } });
    emit({
      serverContent: { interimInputTranscription: { text: "Mara, can you" } },
    });
    emit({ serverContent: { inputTranscription: { text: "Mara, please" } } });
    await vi.advanceTimersByTimeAsync(700);
    expect(session.onEvent).not.toHaveBeenCalledWith(
      expect.objectContaining({ type: "userTranscript" }),
    );

    emit({ voiceActivity: { type: "ACTIVITY_END" } });
    emit({
      serverContent: {
        inputTranscription: { text: " flash my lights." },
        outputTranscription: { text: "One" },
      },
    });
    emit({
      serverContent: {
        outputTranscription: { text: " moment." },
        generationComplete: true,
      },
    });
    emit({ serverContent: { turnComplete: true } });
    await vi.advanceTimersByTimeAsync(100);

    const events = session.onEvent.mock.calls.map(([event]) => event);
    expect(events.filter((event) => event.type === "userTranscript")).toEqual([
      {
        type: "userTranscript",
        text: "Mara, please flash my lights.",
        turnId: expect.any(String),
        source: "microphone",
        final: true,
      },
    ]);
    expect(events.filter((event) => event.type === "agentTranscript")).toEqual([
      {
        type: "agentTranscript",
        text: "One moment.",
        turnId: expect.any(String),
      },
    ]);

    emit({ voiceActivity: { type: "ACTIVITY_START" } });
    emit({
      serverContent: {
        inputTranscription: { text: "Thank you.", finished: true },
      },
    });
    emit({ voiceActivity: { type: "ACTIVITY_END" } });
    await vi.advanceTimersByTimeAsync(100);
    const finalTurns = session.onEvent.mock.calls
      .map(([event]) => event)
      .filter((event) => event.type === "userTranscript");
    expect(finalTurns.map(({ text }) => text)).toEqual([
      "Mara, please flash my lights.",
      "Thank you.",
    ]);
    expect(new Set(finalTurns.map(({ turnId }) => turnId)).size).toBe(2);
    await provider.end();
  });

  it("waits for microphone speech and playback to end before dispatching ordinary turns", async () => {
    const { provider, emit, sent, drain } = await connected();
    emit({ voiceActivity: { type: "ACTIVITY_START" } });
    provider.injectContext("[CONTEXT] A quiet garage");
    const queued = provider.announce(arrival, "medium");
    const later = provider.announce(arrival, "low");
    const rejected = expect(later).rejects.toThrow("call ended");
    await vi.advanceTimersByTimeAsync(600);
    expect(sent).toEqual([]);

    emit({ voiceActivity: { type: "ACTIVITY_END" } });
    emit({ serverContent: { modelTurn: { parts: [audioPart] } } });
    emit({ serverContent: { turnComplete: true } });
    await vi.advanceTimersByTimeAsync(100);
    expect(sent).toEqual([]);

    drain();
    await queued;
    expect(sent).toEqual([
      textTurn("[CONTEXT] A quiet garage", false),
      textTurn(formatAnnouncement(arrival, "medium"), true),
    ]);
    await provider.end();
    await rejected;
  });

  it("dispatches high urgency immediately and flushes queued PCM on interruption", async () => {
    const { provider, emit, sent, audio, session, socket } = await connected();
    emit({ serverContent: { modelTurn: { parts: [audioPart] } } });
    expect(session.onEvent).toHaveBeenLastCalledWith({
      type: "state",
      state: "speaking",
      reason: undefined,
    });

    emit({ voiceActivity: { type: "ACTIVITY_START" } });
    emit({ serverContent: { interrupted: true } });
    expect(audio.flush).toHaveBeenCalledOnce();
    await provider.announce(approach, "high");
    expect(sent).toEqual([
      textTurn(formatAnnouncement(approach, "high"), true),
    ]);
    expect(audio.flush).toHaveBeenCalledTimes(2);

    await provider.end();
    expect(socket.close).toHaveBeenCalledExactlyOnceWith(1000);
    expect(audio.close).toHaveBeenCalledOnce();
    expect(session.onEvent).toHaveBeenLastCalledWith({
      type: "state",
      state: "ended",
      reason: "user_request",
    });
  });

  it("correlates tool results by ID, ignores duplicates and drops canceled responses", async () => {
    const { provider, emit, sent, session } = await connected();
    const tools = {
      toolCall: {
        functionCalls: [
          {
            id: "flash",
            name: "vehicle_action",
            args: { action: "flash_lights" },
          },
          { id: "cancelled", name: "get_surroundings", args: {} },
        ],
      },
    };
    emit(tools);
    emit(tools);
    emit({ toolCallCancellation: { ids: ["cancelled"] } });
    await vi.advanceTimersByTimeAsync(0);

    expect(session.handleTool).toHaveBeenCalledTimes(2);
    expect(sent).toEqual([
      {
        toolResponse: {
          functionResponses: [
            {
              id: "flash",
              name: "vehicle_action",
              response: { result: '{"status":"done"}' },
            },
          ],
        },
      },
    ]);
    await provider.end();
  });
});
