import {
  type AnnounceEvent,
  type ClientMessage,
  endReasons,
  type Urgency,
  type VoiceEvent,
  type VoiceProvider,
  type VoiceSessionResponse,
  type VoiceState,
  type VoiceToolCall,
  type VoiceTranscriptMessage,
  vehicleActions,
} from "@night-companion/shared";
import { useEffect, useRef, useState } from "react";

const VEHICLE_LABELS = {
  flash_lights: "Lights flashed",
  honk: "Horn sounded",
  headlights_on: "Headlights on",
  lock: "Doors locked",
  unlock: "Doors unlocked",
} satisfies Record<(typeof vehicleActions)[number], string>;

type ActiveCall = {
  controller: AbortController;
  provider?: VoiceProvider;
  state: VoiceState;
  endReason?: (typeof endReasons)[number];
  endTimer?: ReturnType<typeof setTimeout>;
};

export function useVoice(send: (message: ClientMessage) => void) {
  const active = useRef<ActiveCall>(null);
  const [state, setState] = useState<VoiceState | "idle">("idle");
  const [muted, setMuted] = useState(false);
  const [turns, setTurns] = useState<VoiceTranscriptMessage[]>([]);
  const [error, setError] = useState<string>();
  const [effect, setEffect] = useState<{ label: string; id: string }>();
  const [toast, setToast] = useState<string>();
  const toastTimer = useRef<ReturnType<typeof setTimeout>>(undefined);

  useEffect(
    () => () => {
      clearTimeout(toastTimer.current);
      const call = active.current;
      active.current = null;
      call?.controller.abort();
      clearTimeout(call?.endTimer);
      void call?.provider?.end().catch(() => undefined);
    },
    [],
  );

  function updateState(call: ActiveCall, next: VoiceState, reason?: string) {
    if (active.current !== call) return;
    if (call.state !== next || next === "connecting") {
      call.state = next;
      send({ type: "voice.state", state: next, reason });
      setState(next);
    }
    if (next === "ended") {
      active.current = null;
      clearTimeout(call.endTimer);
    } else if (next === "listening" && call.endReason) {
      void close(call.endReason);
    }
  }

  function record(event: VoiceTranscriptMessage) {
    send(event);
    setTurns((previous) => {
      const index = previous.findIndex(({ turnId }) => event.turnId === turnId);
      if (event.role === "agent" && event.correction) {
        return previous.flatMap((turn) =>
          turn.turnId === event.turnId ? (event.text ? [event] : []) : [turn],
        );
      }
      return index >= 0 ? previous : [...previous.slice(-5), event];
    });
  }

  function onEvent(call: ActiveCall, event: VoiceEvent) {
    if (active.current !== call) return;
    switch (event.type) {
      case "state":
        updateState(call, event.state, event.reason);
        break;
      case "userTranscript":
        if (event.final && event.text.trim())
          record({
            type: "voice.transcript",
            role: "user",
            source: "microphone",
            final: true,
            text: event.text,
            turnId: event.turnId,
          });
        break;
      case "agentTranscript":
        if (event.text.trim() || event.correction)
          record({
            type: "voice.transcript",
            role: "agent",
            text: event.text,
            turnId: event.turnId,
            correction: event.correction,
          });
        break;
      case "error":
        setError(event.message);
        break;
    }
  }

  async function handleTool(
    call: ActiveCall,
    { name, args, id }: VoiceToolCall,
    contacts: string,
  ) {
    if (active.current !== call) return JSON.stringify({ status: "denied" });
    if (name === "vehicle_action") {
      const action = vehicleActions.find((value) => value === args.action);
      if (!action || Object.keys(args).length !== 1)
        return JSON.stringify({ status: "denied" });
      setEffect({ label: VEHICLE_LABELS[action], id });
      return JSON.stringify({ status: "completed", action });
    }
    if (name === "end_companion_call") {
      const reason = endReasons.find((value) => value === args.reason);
      if (!reason || Object.keys(args).length !== 1)
        return JSON.stringify({ status: "denied" });
      if (!call.endReason) {
        call.endReason = reason;
        // Allow the farewell to play before closing the SDK session.
        call.endTimer = setTimeout(
          () => {
            if (active.current === call) void close(reason);
          },
          call.state === "speaking" ? 3500 : 1500,
        );
      }
      return JSON.stringify({ status: "requested", reason });
    }
    if (name === "contact_friend") {
      const requested = args.name;
      const contact =
        typeof requested === "string" && Object.keys(args).length === 1
          ? contacts
              .split(",")
              .map((value) => value.trim())
              .find(
                (value) =>
                  value.toLowerCase() === requested.trim().toLowerCase(),
              )
          : undefined;
      if (!contact) return JSON.stringify({ status: "denied" });
      setToast(`Contact requested for ${contact}`);
      clearTimeout(toastTimer.current);
      toastTimer.current = setTimeout(() => setToast(undefined), 4500);
      return JSON.stringify({ status: "requested" });
    }
    if (Object.keys(args).length) return JSON.stringify({ status: "denied" });
    return JSON.stringify({
      status: "available",
      simulated: true,
      freshness: "current",
      visible_areas: ["aisle near the parked car"],
      coverage_limit: "The camera cannot see beyond the next corner.",
      movement: "Nobody visible in the aisle.",
      landmark: "elevator",
      landmark_distance_m: 20,
    });
  }

  async function start() {
    if (active.current) return;
    const call: ActiveCall = {
      controller: new AbortController(),
      state: "connecting",
    };
    active.current = call;
    setError(undefined);
    setMuted(false);
    setTurns([]);
    setEffect(undefined);
    setToast(undefined);
    clearTimeout(toastTimer.current);
    updateState(call, "connecting");

    try {
      const response = await fetch("/api/voice/session", {
        method: "POST",
        signal: AbortSignal.any([
          call.controller.signal,
          AbortSignal.timeout(10_000),
        ]),
      });
      if (!response.ok) {
        const { error: detail } = await response.json().catch(() => ({}));
        throw new Error(
          typeof detail === "string"
            ? detail
            : "Could not start Mara’s session.",
        );
      }
      const credentials: VoiceSessionResponse = await response.json();
      const provider =
        credentials.provider === "elevenlabs"
          ? new (
              await import("./ElevenLabsVoiceProvider")
            ).ElevenLabsVoiceProvider()
          : new (
              await import("./OpenAIRealtimeVoiceProvider")
            ).OpenAIRealtimeVoiceProvider();
      if (active.current !== call) return;
      call.provider = provider;
      await provider.connect({
        credentials,
        onEvent: (event) => onEvent(call, event),
        handleTool: (tool) =>
          handleTool(call, tool, credentials.dynamicVariables.contacts),
      });
    } catch (problem) {
      if (
        call.controller.signal.aborted ||
        (active.current && active.current !== call)
      )
        return;
      setError(
        call.provider
          ? "Could not connect to Mara. Check your microphone and internet connection, then try again."
          : problem instanceof Error
            ? problem.message
            : "Could not start Mara’s session.",
      );
      updateState(call, "ended", "connection_error");
    }
  }

  async function close(reason = "user_request") {
    const call = active.current;
    if (!call) return;
    call.controller.abort();
    try {
      await call.provider?.end(reason);
    } catch {
      setError("Mara’s connection closed unexpectedly.");
    } finally {
      updateState(call, "ended", reason);
      setMuted(false);
    }
  }

  function toggleMute() {
    active.current?.provider?.setMuted(!muted);
    setMuted(!muted);
  }

  return {
    state,
    muted,
    turns,
    error,
    effect,
    toast,
    start,
    close,
    toggleMute,
    injectContext(text: string) {
      active.current?.provider?.injectContext(text);
    },
    announce(event: AnnounceEvent, urgency: Urgency) {
      return (
        active.current?.provider?.announce(event, urgency) ??
        Promise.reject(new Error("Start a call first."))
      );
    },
  };
}

export type VoiceControls = ReturnType<typeof useVoice>;
