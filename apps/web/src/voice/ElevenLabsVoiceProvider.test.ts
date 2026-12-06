import { Conversation } from "@elevenlabs/client";
import { formatAnnouncement, type VoiceSession } from "@night-companion/shared";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ElevenLabsVoiceProvider } from "./ElevenLabsVoiceProvider";

vi.mock("@elevenlabs/client", () => ({
  Conversation: { startSession: vi.fn() },
}));

const arrival = { type: "arrival_offer" } as const;
const urgent = {
  type: "approach",
  direction: "ahead_right",
  distance_m: 5,
  behaviour: "coming towards you",
} as const;
const sdk = {
  endSession: vi.fn(async () => undefined),
  sendContextualUpdate: vi.fn(),
  sendUserMessage: vi.fn(),
  setMicMuted: vi.fn(),
};
const session: VoiceSession = {
  credentials: {
    provider: "elevenlabs",
    agentId: "test-agent",
    conversationToken: "test-token",
    dynamicVariables: {
      user_name: "Lena",
      car_name: "Car",
      location_description: "",
      memories: "",
      contacts: "Anna",
      end_phrase_hint: "",
    },
    toolNames: { vehicle_action: "nc_vehicle_action" },
  },
  onEvent: vi.fn(),
  handleTool: vi.fn(async () => '{"status":"completed"}'),
};

async function connected() {
  const provider = new ElevenLabsVoiceProvider();
  await provider.connect(session);
  const callbacks = vi.mocked(Conversation.startSession).mock.calls[0]?.[0];
  if (!callbacks) throw new Error("Missing session options");
  return { provider, callbacks };
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.useFakeTimers();
  vi.mocked(Conversation.startSession).mockResolvedValue(
    sdk as unknown as Conversation,
  );
});
afterEach(() => vi.useRealTimers());

describe("ElevenLabs browser adapter", () => {
  it("waits while the agent speaks and delivers urgent events first at the pause", async () => {
    const { provider, callbacks } = await connected();
    expect(callbacks).toMatchObject({
      connectionType: "webrtc",
      conversationToken: "test-token",
    });
    callbacks.onModeChange?.({ mode: "speaking" });
    const queued = provider.announce(arrival, "low");
    expect(sdk.sendUserMessage).not.toHaveBeenCalled();

    const priority = provider.announce(urgent, "high");
    expect(sdk.sendUserMessage).not.toHaveBeenCalled();
    callbacks.onModeChange?.({ mode: "listening" });
    await priority;
    expect(sdk.sendUserMessage).toHaveBeenCalledExactlyOnceWith(
      formatAnnouncement(urgent, "high"),
    );
    callbacks.onModeChange?.({ mode: "listening" });
    await vi.advanceTimersByTimeAsync(2500);
    await queued;
    expect(sdk.sendUserMessage).toHaveBeenNthCalledWith(
      2,
      formatAnnouncement(arrival, "low"),
    );
    await provider.end();
  });

  it("queues while microphone VAD is active, drains one per pause, and rejects on end", async () => {
    const { provider, callbacks } = await connected();
    callbacks.onVadScore?.({ vadScore: 0.9 });
    const first = provider.announce(arrival, "medium");
    const later = provider.announce(arrival, "low");
    const dropped = expect(later).rejects.toThrow("call ended");
    await vi.advanceTimersByTimeAsync(450);
    callbacks.onVadScore?.({ vadScore: 0.88 });
    await vi.advanceTimersByTimeAsync(450);
    expect(sdk.sendUserMessage).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(100);
    await first;
    expect(sdk.sendUserMessage).toHaveBeenCalledExactlyOnceWith(
      formatAnnouncement(arrival, "medium"),
    );
    await provider.end();
    await dropped;
    expect(sdk.endSession).toHaveBeenCalledOnce();
  });

  it("waits through the deadline for both speakers to pause", async () => {
    const { provider, callbacks } = await connected();
    callbacks.onModeChange?.({ mode: "speaking" });
    const vad = setInterval(
      () => callbacks.onVadScore?.({ vadScore: 0.9 }),
      100,
    );
    const warning = provider.announce(urgent, "medium", "person-1");

    await vi.advanceTimersByTimeAsync(2199);
    expect(sdk.sendUserMessage).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(500);
    expect(sdk.sendUserMessage).not.toHaveBeenCalled();
    clearInterval(vad);
    callbacks.onModeChange?.({ mode: "listening" });
    await vi.advanceTimersByTimeAsync(550);
    await warning;
    expect(sdk.sendUserMessage).toHaveBeenCalledExactlyOnceWith(
      formatAnnouncement(urgent, "medium"),
    );
    clearInterval(vad);
    await provider.end();
  });

  it("keeps injected turns out of microphone transcripts and dispatches the aliased tool", async () => {
    const { provider, callbacks } = await connected();
    const line = formatAnnouncement(arrival, "high");
    await provider.announce(arrival, "high");
    callbacks.onMessage?.({
      message: line,
      role: "user",
      source: "user",
      event_id: 1,
    });
    callbacks.onMessage?.({
      message: "Hi Mara",
      role: "user",
      source: "user",
      event_id: 2,
    });
    expect(session.onEvent).not.toHaveBeenCalledWith(
      expect.objectContaining({ text: line }),
    );
    expect(session.onEvent).toHaveBeenCalledWith(
      expect.objectContaining({
        type: "userTranscript",
        source: "microphone",
        text: "Hi Mara",
        final: true,
      }),
    );
    callbacks.onIncomingEvent?.({
      type: "client_tool_call",
      client_tool_call: {
        tool_name: "nc_vehicle_action",
        tool_call_id: "call_1",
      },
    });
    await callbacks.clientTools?.nc_vehicle_action?.({
      action: "flash_lights",
    });
    await callbacks.clientTools?.nc_vehicle_action?.({
      action: "flash_lights",
    });
    expect(session.handleTool).toHaveBeenCalledExactlyOnceWith({
      id: "call_1",
      name: "vehicle_action",
      args: { action: "flash_lights" },
    });
    await provider.end();
  });

  it("sends a confirmed action result after a pause and excludes its echo from transcripts", async () => {
    const { provider, callbacks } = await connected();
    callbacks.onVadScore?.({ vadScore: 0.9 });
    const result = provider.confirmVehicleAction("flash_lights", "done");
    expect(sdk.sendUserMessage).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(550);
    await result;
    const line = "[ACTION_RESULT action=flash_lights status=done]";
    expect(sdk.sendUserMessage).toHaveBeenCalledExactlyOnceWith(line);
    callbacks.onMessage?.({
      message: line,
      role: "user",
      source: "user",
      event_id: 1,
    });
    expect(session.onEvent).not.toHaveBeenCalledWith(
      expect.objectContaining({ type: "userTranscript" }),
    );
    await provider.end();
  });
});
