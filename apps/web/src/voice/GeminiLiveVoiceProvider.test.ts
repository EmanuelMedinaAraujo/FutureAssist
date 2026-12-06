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

  it("forces a medium warning at the deadline through ongoing mic noise and playback", async () => {
    const { provider, emit, sent, audio } = await connected();
    const mic = audio.start.mock.calls[0]?.[0];
    const noise = setInterval(
      () => mic?.({ pcm: new ArrayBuffer(16), rms: 0.035 }),
      40,
    );
    await vi.advanceTimersByTimeAsync(40);
    expect(sent[0]).toHaveProperty("realtimeInput.audio");
    emit({ serverContent: { modelTurn: { parts: [audioPart] } } });
    const warning = provider.announce(medium, "medium", "person-1");
    const announcements = () => sent.filter((item) => "clientContent" in item);

    await vi.advanceTimersByTimeAsync(2199);
    expect(announcements()).toEqual([]);
    expect(audio.playing).toBe(true);
    await vi.advanceTimersByTimeAsync(1);
    await warning;
    expect(announcements()).toEqual([
      textTurn(formatAnnouncement(medium, "medium"), true),
    ]);
    expect(audio.flush).toHaveBeenCalledOnce();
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

  it("dispatches high during speech and generation and suppresses medium for its track only", async () => {
    const { provider, emit, sent, audio } = await connected();
    emit({ voiceActivity: { type: "ACTIVITY_START" } });
    emit({ serverContent: { modelTurn: { parts: [audioPart] } } });
    const superseded = provider.announce(medium, "medium", "person-1");
    const other = provider.announce(medium, "medium", "person-2");
    await provider.announce(approach, "high", "person-1");
    await superseded;
    await provider.announce(medium, "medium", "person-1");
    expect(sent).toEqual([
      textTurn(formatAnnouncement(approach, "high"), true),
    ]);
    expect(audio.flush).toHaveBeenCalledOnce();

    await vi.advanceTimersByTimeAsync(2200);
    await other;
    expect(sent).toEqual([
      textTurn(formatAnnouncement(approach, "high"), true),
      textTurn(formatAnnouncement(medium, "medium"), true),
    ]);
    await provider.end();
  });

  it("waits for the warning after the interrupted turn completes", async () => {
    const { provider, emit, sent, audio, drain } = await connected();
    emit({ serverContent: { modelTurn: { parts: [audioPart] } } });
    await provider.announce(approach, "high", "person-1");
    provider.injectContext("[CONTEXT] A quiet garage");

    emit({ serverContent: { modelTurn: { parts: [audioPart] } } });
    emit({ serverContent: { interrupted: true } });
    emit({ serverContent: { turnComplete: true } });
    expect(audio.play).toHaveBeenCalledOnce();
    expect(sent).toEqual([
      textTurn(formatAnnouncement(approach, "high"), true),
    ]);

    emit({ serverContent: { modelTurn: { parts: [audioPart] } } });
    emit({ serverContent: { turnComplete: true } });
    drain();
    expect(audio.play).toHaveBeenCalledTimes(2);
    expect(sent.at(-1)).toEqual(textTurn("[CONTEXT] A quiet garage", false));
    await provider.end();
  });

  it("replaces a pending approach with a newer position or a confirmed departure", async () => {
    const { provider, emit, sent } = await connected();
    emit({ voiceActivity: { type: "ACTIVITY_START" } });
    const first = provider.announce(medium, "medium", "person-1");
    await vi.advanceTimersByTimeAsync(600);
    const nearer = { ...medium, distance_m: 11 };
    const update = provider.announce(nearer, "medium", "person-1");
    await first;

    await vi.advanceTimersByTimeAsync(1599);
    expect(sent).toEqual([]);
    await vi.advanceTimersByTimeAsync(1);
    await update;
    expect(sent).toEqual([
      textTurn(formatAnnouncement(nearer, "medium"), true),
    ]);

    // The turn-away corrects the warning once its first words are audible,
    // cutting in mid-sentence rather than replacing it unheard.
    const later = provider.announce(nearer, "medium", "person-1");
    const departed = provider.announce(departure, "low", "person-1");
    await later;
    await vi.advanceTimersByTimeAsync(2499);
    expect(sent).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);
    await departed;
    expect(sent).toEqual([
      textTurn(formatAnnouncement(nearer, "medium"), true),
      textTurn(formatAnnouncement(departure, "low"), true),
    ]);
    await provider.end();
  });

  it("keeps the words of a reply an announcement cuts off", async () => {
    const { provider, emit, session } = await connected();
    emit({
      serverContent: {
        modelTurn: { parts: [audioPart] },
        outputTranscription: { text: "Someone is about eight metres behind." },
      },
    });
    await provider.announce(approach, "high", "person-4");
    expect(session.onEvent).toHaveBeenCalledWith(
      expect.objectContaining({
        type: "agentTranscript",
        text: "Someone is about eight metres behind…",
      }),
    );
    await provider.end();
  });

  it("corrects a warning already heard within a moment", async () => {
    const { provider, emit, sent } = await connected();
    emit({ voiceActivity: { type: "ACTIVITY_START" } });
    void provider.announce(medium, "medium", "person-3");
    await vi.advanceTimersByTimeAsync(2200);
    expect(sent).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(4000);
    const departed = provider.announce(departure, "low", "person-3");
    await vi.advanceTimersByTimeAsync(599);
    expect(sent).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);
    await departed;
    expect(sent.at(-1)).toEqual(
      textTurn(formatAnnouncement(departure, "low"), true),
    );
    await provider.end();
  });

  it("drops a turn-away for someone Mara never warned about", async () => {
    const { provider, emit, sent } = await connected();
    emit({ voiceActivity: { type: "ACTIVITY_START" } });
    const pending = provider.announce(medium, "medium", "person-2");
    const departed = provider.announce(departure, "low", "person-2");
    await pending;
    await departed;
    await vi.advanceTimersByTimeAsync(6000);
    expect(sent).toEqual([]);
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
