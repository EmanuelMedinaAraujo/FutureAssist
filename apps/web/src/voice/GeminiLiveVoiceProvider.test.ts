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
  behaviour: "coming towards you",
} as const;

const medium = { ...approach, distance_m: 15, behaviour: "walking your way" };
const departure = {
  type: "person_moved_away",
  direction: "behind_right",
  behaviour: "moving away from you",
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

  it("preserves playback during the phone handover and acknowledges it after a warning", async () => {
    const { provider, emit, sent, audio, socket, drain } = await connected();
    const context = '[CONTEXT] {"session_state":"COMPANION_PHONE"}';
    const handover = { type: "handover_to_phone" } as const;

    emit({ serverContent: { modelTurn: { parts: [audioPart] } } });
    provider.injectContext(context);
    const acknowledgment = provider.announce(handover, "low");
    await vi.advanceTimersByTimeAsync(5100);
    expect(sent).toEqual([]);
    expect(audio.playing).toBe(true);
    expect(audio.flush).not.toHaveBeenCalled();

    const warning = provider.announce(medium, "medium", "person-1");
    emit({ serverContent: { turnComplete: true } });
    drain();
    await warning;
    expect(sent).toEqual([
      textTurn(context, false),
      textTurn(formatAnnouncement(medium, "medium"), true),
    ]);
    emit({
      serverContent: { modelTurn: { parts: [audioPart] }, turnComplete: true },
    });
    drain();
    await acknowledgment;
    expect(sent.at(-1)).toEqual(
      textTurn(formatAnnouncement(handover, "low"), true),
    );
    expect(socket.close).not.toHaveBeenCalled();
    await provider.end();
  });

  it("closes the live socket and audio when hung up during playback", async () => {
    const { provider, emit, audio, socket } = await connected();
    emit({ serverContent: { modelTurn: { parts: [audioPart] } } });

    const ending = provider.end("user_request");
    expect(socket.close).toHaveBeenCalledExactlyOnceWith(1000);
    expect(audio.close).toHaveBeenCalledOnce();
    expect(socket.onmessage).toBeNull();
    await ending;
  });

  it("preserves audio until the user actually interrupts", async () => {
    const { provider, emit, audio, sent } = await connected();
    emit({ serverContent: { modelTurn: { parts: [audioPart] } } });
    const warning = provider.announce(approach, "high");
    await vi.advanceTimersByTimeAsync(2500);
    expect(audio.flush).not.toHaveBeenCalled();
    expect(sent).toEqual([]);
    emit({ voiceActivity: { type: "ACTIVITY_START" } });
    emit({ serverContent: { interrupted: true, turnComplete: true } });
    expect(audio.flush).toHaveBeenCalledOnce();
    expect(sent).toEqual([]);
    emit({ voiceActivity: { type: "ACTIVITY_END" } });
    await vi.advanceTimersByTimeAsync(3200);
    await warning;
    expect(sent).toEqual([
      textTurn(formatAnnouncement(approach, "high"), true),
    ]);
    await provider.end();
  });

  it("waits for playback to drain even after the mic noise deadline", async () => {
    const { provider, emit, audio, drain, sent } = await connected();
    const mic = audio.start.mock.calls[0]?.[0];
    const noise = setInterval(
      () => mic?.({ pcm: new ArrayBuffer(16), rms: 0.035 }),
      40,
    );
    emit({ serverContent: { modelTurn: { parts: [audioPart] } } });
    const warning = provider.announce(medium, "medium", "person-1");
    emit({ serverContent: { turnComplete: true } });
    await vi.advanceTimersByTimeAsync(3000);
    const announcements = () => sent.filter((item) => "clientContent" in item);
    expect(announcements()).toEqual([]);
    expect(audio.flush).not.toHaveBeenCalled();
    drain();
    await vi.advanceTimersByTimeAsync(200);
    await warning;
    expect(announcements()).toEqual([
      textTurn(formatAnnouncement(medium, "medium"), true),
    ]);
    clearInterval(noise);
    await provider.end();
  });

  it("drops a safety warning when its deadline callback runs after expiry", async () => {
    const { provider, emit, sent, audio } = await connected();
    emit({ voiceActivity: { type: "ACTIVITY_START" } });
    const warning = provider.announce(medium, "medium", "person-1");

    // A throttled or suspended page can resume after the warning expires.
    vi.setSystemTime(Date.now() + 10_000);
    await vi.advanceTimersByTimeAsync(2200);
    await warning;
    expect(sent).toEqual([]);
    expect(audio.flush).not.toHaveBeenCalled();
    await provider.end();
  });

  it("finishes the 12 metre warning before reporting the turn away and drops the stale 8 metre update", async () => {
    const { provider, emit, session, sent, audio, drain } = await connected();
    const first = { ...medium, distance_m: 12, direction: "behind" } as const;
    await provider.announce(first, "medium", "walker");
    emit({
      serverContent: {
        modelTurn: { parts: [audioPart] },
        outputTranscription: { text: "Someone is about twelve metres" },
      },
    });
    const closer = provider.announce(
      { ...first, distance_m: 8 },
      "high",
      "walker",
    );
    const away = provider.announce(departure, "low", "walker");
    await closer;
    await vi.advanceTimersByTimeAsync(3000);
    emit({
      serverContent: {
        outputTranscription: { text: " behind you." },
        turnComplete: true,
      },
    });
    expect(sent).toHaveLength(1);
    expect(audio.playing).toBe(true);
    expect(session.onEvent).toHaveBeenCalledWith(
      expect.objectContaining({
        type: "agentTranscript",
        text: "Someone is about twelve metres behind you.",
      }),
    );
    drain();
    await away;
    expect(sent).toEqual([
      textTurn(formatAnnouncement(first, "medium"), true),
      textTurn(formatAnnouncement(departure, "low"), true),
    ]);
    expect(audio.flush).not.toHaveBeenCalled();
    await provider.end();
  });

  it("prioritises a closer pending approach while preserving other tracks", async () => {
    const { provider, emit, sent, drain } = await connected();
    emit({ serverContent: { modelTurn: { parts: [audioPart] } } });
    const superseded = provider.announce(medium, "medium", "a");
    const other = provider.announce(medium, "medium", "b");
    const closer = provider.announce(approach, "high", "a");
    await superseded;
    drain();
    expect(sent).toHaveLength(0);
    emit({ serverContent: { turnComplete: true } });
    await closer;
    await provider.announce(medium, "medium", "a");
    emit({
      serverContent: { modelTurn: { parts: [audioPart] }, turnComplete: true },
    });
    drain();
    await other;
    expect(sent).toEqual([
      textTurn(formatAnnouncement(approach, "high"), true),
      textTurn(formatAnnouncement(medium, "medium"), true),
    ]);
    await provider.end();
  });

  it("reports a completed turn-away when the original approach was still queued", async () => {
    const { provider, emit, sent } = await connected();
    emit({ voiceActivity: { type: "ACTIVITY_START" } });
    const pending = provider.announce(medium, "medium", "person-2");
    const departed = provider.announce(departure, "low", "person-2");
    await pending;
    expect(sent).toEqual([]);
    emit({
      voiceActivity: { type: "ACTIVITY_END" },
      serverContent: { turnComplete: true },
    });
    await vi.advanceTimersByTimeAsync(600);
    await departed;
    expect(sent).toEqual([
      textTurn(
        formatAnnouncement({ ...departure, firstNotice: true }, "low"),
        true,
      ),
    ]);
    await provider.end();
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
