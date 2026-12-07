import {
  type ActionStatus,
  type AnnounceEvent,
  type EndReason,
  endReasons,
  formatContext,
  formatCovertAction,
  formatSession,
  liveFarewell,
  requestedCamera,
  type SceneContext,
  type SessionInput,
  type Urgency,
  type VehicleAction,
  type VehicleServerMessage,
  type VoiceEvent,
  type VoiceProvider,
  type VoiceSessionResponse,
  type VoiceState,
  type VoiceToolCall,
  type VoiceTranscriptMessage,
  vehicleActions,
} from "@night-companion/shared";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import type { useConnection } from "../useConnection";
import { farewellClipUrl, playFarewellClip } from "./farewell";
import type { GptLiveVoiceProvider } from "./GptLiveVoiceProvider";

const DECLINE_CLOSE_TIMEOUT_MS = 3000;
const FAREWELL_QUIET_MS = 750;

const VEHICLE_LABELS = {
  flash_lights: "Lights flashed",
  honk: "Horn sounded",
  headlights_on: "Headlights on",
  headlights_off: "Headlights off",
  lock: "Doors locked",
} satisfies Record<VehicleAction, string>;

type VehicleCommand = Extract<
  VehicleServerMessage,
  { type: "vehicle.command" }
>;

type ActiveCall = {
  controller: AbortController;
  provider?: VoiceProvider;
  gptLive?: GptLiveVoiceProvider;
  state: VoiceState;
  endReason?: EndReason | "offer_declined";
  endTimer?: ReturnType<typeof setTimeout>;
  replyStarted?: boolean;
  playingFarewell?: boolean;
  camera?: {
    name: string;
    at: number;
    still: Promise<CameraStill | undefined>;
  };
  vehicleResults: Map<string, ActionStatus | "pending">;
  vehicleTools: Map<string, (status: ActionStatus) => void>;
  sessionTools: Map<string, (status: "requested" | "denied") => void>;
};

/** A camera still for Mara's show_camera tool. */
type CameraStill = {
  camera: string;
  image: string;
  people: {
    distance_m: number;
    direction: string;
    approaching: boolean;
  }[];
  showsYou: boolean;
};

export function useVoice(
  {
    clientId,
    provider: selected,
    send,
    subscribe,
  }: ReturnType<typeof useConnection>,
  { muted, toggleMute }: { muted: boolean; toggleMute: () => void },
  getSurroundings?: () => unknown,
  showCamera?: (camera: string) => Promise<CameraStill | undefined>,
  audio: AudioContext | null = null,
) {
  const active = useRef<ActiveCall>(null);
  const pendingEnd = useRef<EndReason>(undefined);
  const sceneContext = useRef<SceneContext>(null);
  const [state, setState] = useState<VoiceState | "idle">("idle");
  const [dismissed, setDismissed] = useState(false);
  const micMuted = useRef(muted);
  const [turns, setTurns] = useState<VoiceTranscriptMessage[]>([]);
  const [error, setError] = useState<string>();
  const [effects, setEffects] = useState<VehicleCommand[]>([]);
  const [toast, setToast] = useState<string>();
  const toastTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const [cameraAlert, setCameraAlert] = useState<string>();
  const cameraAlertTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const cameraForLive = useRef(showCamera);
  cameraForLive.current = showCamera;

  useLayoutEffect(() => {
    micMuted.current = muted;
    const call = active.current;
    if (call && (!call.endReason || call.endReason === "offer_declined"))
      call.provider?.setMuted(muted);
  }, [muted]);

  const record = useCallback(
    (event: VoiceTranscriptMessage, publish = true) => {
      if (publish) send(event);
      setTurns((previous) => {
        const index = previous.findIndex(
          ({ turnId }) => event.turnId === turnId,
        );
        if (event.role === "agent" && event.correction) {
          return previous.flatMap((turn) =>
            turn.turnId === event.turnId ? (event.text ? [event] : []) : [turn],
          );
        }
        return index >= 0 ? previous : [...previous, event];
      });
    },
    [send],
  );

  const completeCall = useCallback(
    (call: ActiveCall, reason?: string) => {
      if (active.current !== call) return;
      active.current = null;
      send({ type: "voice.state", state: "ended", reason });
      setState("ended");
      if (reason === "user_request") setDismissed(true);
      for (const finish of call.vehicleTools.values()) finish("denied");
      for (const finish of call.sessionTools.values()) finish("denied");
      clearTimeout(call.endTimer);
    },
    [send],
  );

  const closeTransport = useCallback(
    async (call: ActiveCall, reason: string) => {
      if (active.current !== call || call.controller.signal.aborted) return;
      call.controller.abort();
      completeCall(call, reason);
      try {
        await call.provider?.end(reason);
      } catch {
        setError("Mara’s connection closed unexpectedly.");
      }
    },
    [completeCall],
  );

  const queueFarewell = useCallback(
    (call: ActiveCall, reason: EndReason) => {
      clearTimeout(call.endTimer);
      if (call.state === "speaking" || call.playingFarewell) return;
      call.endTimer = setTimeout(() => {
        if (active.current !== call) return;
        call.playingFarewell = true;
        // Release the provider before the local clip so it cannot produce a
        // second goodbye or talk over the one the browser is playing.
        const provider = call.provider;
        call.provider = undefined;
        void provider?.end(reason).catch(() => undefined);
        void playFarewellClip(farewellClipUrl, call.controller.signal, () => {
          setState("speaking");
          record(
            {
              type: "voice.transcript",
              role: "agent",
              turnId: crypto.randomUUID(),
              text: liveFarewell,
            },
            false,
          );
          performance.mark("companion:farewell-playing");
        }).then(
          () => {
            performance.mark("companion:farewell-drained");
            return closeTransport(call, reason);
          },
          () => {
            if (active.current !== call) return;
            setError("Mara’s farewell audio could not play.");
            return closeTransport(call, reason);
          },
        );
      }, FAREWELL_QUIET_MS);
    },
    [closeTransport, record],
  );

  const closeAfterReply = useCallback(
    (call: ActiveCall, reason: NonNullable<ActiveCall["endReason"]>) => {
      if (active.current !== call || call.endReason) return;
      call.endReason = reason;
      if (call.gptLive) {
        void call.gptLive.playFarewell().then(
          () => closeTransport(call, reason),
          () => {
            if (active.current !== call) return;
            setError("Mara’s farewell audio could not play.");
            return closeTransport(call, reason);
          },
        );
        return;
      }
      if (reason !== "offer_declined") {
        call.provider?.setMuted(true);
        queueFarewell(call, reason);
        return;
      }
      // The timeout is only for a reply that never starts. The provider
      // reports listening after playback drains, even for a long farewell.
      call.endTimer = setTimeout(
        () => void closeTransport(call, reason),
        DECLINE_CLOSE_TIMEOUT_MS,
      );
    },
    [closeTransport, queueFarewell],
  );

  useEffect(
    () => () => {
      clearTimeout(toastTimer.current);
      clearTimeout(cameraAlertTimer.current);
      const call = active.current;
      active.current = null;
      call?.controller.abort();
      for (const finish of call?.vehicleTools.values() ?? []) finish("denied");
      for (const finish of call?.sessionTools.values() ?? []) finish("denied");
      clearTimeout(call?.endTimer);
      void call?.provider?.end().catch(() => undefined);
    },
    [],
  );

  useEffect(
    () =>
      subscribe((message) => {
        const call = active.current;
        switch (message.type) {
          case "hello":
            if (
              pendingEnd.current &&
              send({ type: "session.end", reason: pendingEnd.current })
            )
              pendingEnd.current = undefined;
            if (!message.resumed) sceneContext.current = null;
            if (call && (!message.resumed || call.gptLive) && !call.endReason) {
              setError(
                "Mara’s call disconnected. Start a new walk to call her again.",
              );
              void closeTransport(call, "transport_lost");
            } else if (call) send({ type: "voice.state", state: call.state });
            else if (message.resumed)
              send({ type: "voice.state", state: "ended" });
            break;
          case "voice.live_error":
            if (!call?.gptLive) break;
            setError(message.message);
            void closeTransport(call, "connection_error");
            break;
          case "voice.live_transcript":
            if (!call?.gptLive) break;
            record(
              {
                type: "voice.transcript",
                role: "user",
                source: "microphone",
                final: true,
                turnId: message.turnId,
                text: message.text,
              },
              false,
            );
            break;
          case "voice.live_turn_end":
            call?.gptLive?.noteTurnEnd(message.turnId);
            break;
          case "voice.live_camera":
            if (call?.gptLive && !call.endReason)
              void cameraForLive
                .current?.(message.camera)
                .catch(() => undefined);
            break;
          case "scene.context":
            sceneContext.current = message.context;
            if (call?.state === "listening" || call?.state === "speaking")
              call.provider?.injectContext(formatContext(message.context));
            break;
          case "scene.announce":
            if (call && !call.endReason) {
              const { event } = message;
              if (
                event.type === "approach" ||
                event.type === "person_moved_away"
              ) {
                const direction = event.direction?.replaceAll("_", " ");
                setCameraAlert(
                  event.type === "approach"
                    ? `Camera spotted someone approaching${direction ? ` from ${direction}` : ""}${event.distance_m === null ? "" : `, about ${Math.round(event.distance_m)} m away`}.`
                    : "The person seen by the car cameras turned away.",
                );
                clearTimeout(cameraAlertTimer.current);
                cameraAlertTimer.current = setTimeout(
                  () => setCameraAlert(undefined),
                  9000,
                );
              }
              void call.provider
                ?.announce(message.event, message.urgency, message.trackId)
                .catch(() => undefined);
            }
            break;
          case "session.event":
            if (!call || call.endReason) break;
            // The phone greeting uses the car's exit status at pick-up.
            if (message.event === "handover_to_phone")
              void call.provider
                ?.deliverSafetyNotice(
                  formatSession(message.event, message.exitStatus),
                )
                .catch(() => undefined);
            else call.provider?.injectContext(formatSession(message.event));
            break;
          case "session.close_voice":
            if (call && message.afterReply)
              closeAfterReply(call, message.reason ?? "offer_declined");
            else if (call) void closeTransport(call, "session_closed");
            break;
          case "session.tool_result":
            call?.sessionTools.get(message.id)?.(message.status);
            break;
          case "vehicle.command": {
            if (!call || call.controller.signal.aborted) {
              send({
                type: "vehicle.result",
                id: message.id,
                status: "denied",
              });
              break;
            }
            const existing = call.vehicleResults.get(message.id);
            if (existing === "pending") break;
            if (existing) {
              send({
                type: "vehicle.result",
                id: message.id,
                status: existing,
              });
              break;
            }
            call.vehicleResults.set(message.id, "pending");
            setEffects((previous) => [
              ...previous.filter(
                ({ id }) => call.vehicleResults.get(id) === "pending",
              ),
              message,
            ]);
            break;
          }
          case "vehicle.tool_result":
            call?.vehicleTools.get(message.id)?.(message.status);
            break;
          case "voice.action_result":
            if (call && !call.controller.signal.aborted)
              void call.provider
                ?.confirmVehicleAction(message.action, message.status)
                .catch(() => undefined);
            break;
          case "voice.deterrent_triggered":
            if (call && !call.controller.signal.aborted) {
              call.provider?.injectContext(
                formatCovertAction({ type: "deterrent_triggered" }),
              );
            }
            break;
          case "escalation.notice":
            if (call && !call.endReason && !call.controller.signal.aborted) {
              const { notice } = message;
              const text =
                notice.type === "covert"
                  ? notice.text
                  : `[CONTACT_ACKNOWLEDGED] ${notice.text}`;
              void call.provider
                ?.deliverSafetyNotice(text)
                .catch(() => undefined);
            }
            break;
        }
      }),
    [send, subscribe, closeTransport, closeAfterReply, record],
  );

  useEffect(() => {
    // The effect indicators are rendered before acknowledging the command.
    const call = active.current;
    for (const { id } of effects) {
      if (call?.vehicleResults.get(id) !== "pending") continue;
      const status = call.controller.signal.aborted ? "denied" : "done";
      call.vehicleResults.set(id, status);
      send({ type: "vehicle.result", id, status });
    }
  }, [effects, send]);

  function updateState(call: ActiveCall, next: VoiceState, reason?: string) {
    if (active.current !== call || call.playingFarewell) return;
    if (next === "ended") {
      if (
        call.endReason &&
        call.endReason !== "offer_declined" &&
        !call.gptLive
      ) {
        call.state = "ended";
        queueFarewell(call, call.endReason);
        return;
      }
      completeCall(call, call.endReason ?? reason);
      return;
    }
    if (call.state !== next || next === "connecting") {
      const wasConnecting = call.state === "connecting";
      if (next === "speaking" && call.endReason) {
        call.replyStarted = true;
        clearTimeout(call.endTimer);
      }
      call.state = next;
      if (next === "listening" && wasConnecting && sceneContext.current)
        call.provider?.injectContext(formatContext(sceneContext.current));
      send({ type: "voice.state", state: next, reason });
      setState(next);
    }
    // If the offer was still playing when the user declined, its drain
    // can precede the reply. The deadline covers a missing reply.
    if (
      next === "listening" &&
      call.endReason === "offer_declined" &&
      call.replyStarted &&
      !call.gptLive
    )
      void closeTransport(call, call.endReason);
    else if (
      call.endReason &&
      call.endReason !== "offer_declined" &&
      !call.gptLive
    )
      queueFarewell(call, call.endReason);
  }

  function onEvent(call: ActiveCall, event: VoiceEvent) {
    if (active.current !== call || call.playingFarewell) return;
    switch (event.type) {
      case "state":
        updateState(call, event.state, event.reason);
        break;
      case "userTranscript":
        if (event.final && event.text.trim()) {
          record({
            type: "voice.transcript",
            role: "user",
            source: "microphone",
            final: true,
            text: event.text,
            turnId: event.turnId,
          });
          const camera = requestedCamera(event.text);
          if (
            camera &&
            !call.endReason &&
            sceneContext.current?.session_state === "COMPANION_PHONE"
          ) {
            void captureCamera(call, camera, true)
              ?.then((still) => {
                if (!still || active.current !== call || call.endReason) return;
                call.provider?.injectContext(
                  `[CAMERA_OBSERVATION] ${JSON.stringify({ camera: still.camera, people: still.people, user_in_view: still.showsYou })}`,
                );
              })
              .catch(() => undefined);
          }
        }
        break;
      case "agentTranscript":
        if (event.text.trim() || event.correction)
          record(
            {
              type: "voice.transcript",
              role: "agent",
              text: event.text,
              turnId: event.turnId,
              correction: event.correction,
            },
            !call.gptLive,
          );
        break;
      case "error":
        setError(event.message);
        break;
    }
  }

  function captureCamera(call: ActiveCall, name: string, fresh = false) {
    if (
      !fresh &&
      call.camera?.name === name &&
      Date.now() - call.camera.at < 2500
    )
      return call.camera.still;
    const still = showCamera?.(name);
    if (still) call.camera = { name, at: Date.now(), still };
    return still;
  }

  async function handleTool(
    call: ActiveCall,
    { name, args, id }: VoiceToolCall,
  ) {
    if (active.current !== call) return JSON.stringify({ status: "denied" });
    if (name === "vehicle_action") {
      const action = vehicleActions.find((value) => value === args.action);
      if (!action || Object.keys(args).length !== 1)
        return JSON.stringify({ status: "denied" });
      return new Promise<string>((resolve) => {
        function finish(status: ActionStatus) {
          clearTimeout(timer);
          call.vehicleTools.delete(id);
          resolve(JSON.stringify({ status, action }));
        }
        const timer = setTimeout(() => finish("denied"), 6500);
        call.vehicleTools.set(id, finish);
        if (!send({ type: "vehicle.tool", id, action })) finish("denied");
      });
    }
    if (name === "end_companion_call") {
      const reason = endReasons.find((value) => value === args.reason);
      if (!reason || Object.keys(args).length !== 1)
        return JSON.stringify({ status: "denied" });
      const status = await requestSessionTool(call, {
        type: "session.end",
        id,
        reason,
      });
      // The server records the intentional end now. Let the farewell finish.
      if (status === "requested") closeAfterReply(call, reason);
      return JSON.stringify({ status, reason });
    }
    if (name === "contact_friend") {
      const requested = args.name;
      if (typeof requested !== "string" || Object.keys(args).length !== 1)
        return JSON.stringify({ status: "denied" });
      const status = await requestSessionTool(call, {
        type: "session.contact_friend",
        id,
        name: requested,
      });
      if (status === "requested") {
        setToast(`Contact requested for ${requested}`);
        clearTimeout(toastTimer.current);
        toastTimer.current = setTimeout(() => setToast(undefined), 4500);
      }
      return JSON.stringify({ status });
    }
    if (name === "show_camera") {
      const requested = args.camera ?? "auto";
      if (typeof requested !== "string" || Object.keys(args).length > 1)
        return JSON.stringify({ status: "denied" });
      const still = await captureCamera(call, requested);
      if (!still || active.current !== call)
        return JSON.stringify({ status: "unavailable" });
      // Mara sees the same still that is now on the phone.
      call.provider?.showImage?.(still.image);
      return JSON.stringify({
        status: "shown_on_phone",
        camera: still.camera,
        user_in_view: still.showsYou,
        people: still.people.map(({ distance_m, direction, approaching }) => ({
          distance_m,
          direction,
          approaching,
        })),
      });
    }
    if (Object.keys(args).length) return JSON.stringify({ status: "denied" });
    if (getSurroundings) return JSON.stringify(getSurroundings());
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

  function requestSessionTool(
    call: ActiveCall,
    message: Extract<
      SessionInput,
      { type: "session.end" | "session.contact_friend" }
    > & { id: string },
  ) {
    return new Promise<"requested" | "denied">((resolve) => {
      function finish(status: "requested" | "denied") {
        clearTimeout(timer);
        call.sessionTools.delete(message.id);
        resolve(status);
      }
      // An ending in other words needs the server's meaning check too.
      const timer = setTimeout(
        () => finish("denied"),
        message.type === "session.end" ? 7000 : 2000,
      );
      call.sessionTools.set(message.id, finish);
      if (!send(message)) finish("denied");
    });
  }

  async function start(resume = false) {
    if (active.current) return;
    const call: ActiveCall = {
      controller: new AbortController(),
      state: "connecting",
      vehicleResults: new Map(),
      vehicleTools: new Map(),
      sessionTools: new Map(),
    };
    active.current = call;
    setDismissed(false);
    setError(undefined);
    if (!resume) setTurns([]);
    setEffects([]);
    setToast(undefined);
    setCameraAlert(undefined);
    clearTimeout(cameraAlertTimer.current);
    clearTimeout(toastTimer.current);
    updateState(call, "connecting");

    try {
      const response = await fetch(`/api/voice/session?provider=${selected}`, {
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
      if (credentials.provider !== selected)
        throw new Error("The server returned a different voice provider.");
      const live =
        credentials.provider === "gpt-live"
          ? new (await import("./GptLiveVoiceProvider")).GptLiveVoiceProvider(
              clientId,
              audio,
            )
          : undefined;
      const provider =
        live ??
        (credentials.provider === "elevenlabs"
          ? new (
              await import("./ElevenLabsVoiceProvider")
            ).ElevenLabsVoiceProvider()
          : credentials.provider === "gemini"
            ? new (
                await import("./GeminiLiveVoiceProvider")
              ).GeminiLiveVoiceProvider()
            : new (
                await import("./OpenAIRealtimeVoiceProvider")
              ).OpenAIRealtimeVoiceProvider());
      if (active.current !== call) return;
      call.gptLive = live;
      call.provider = provider;
      provider.setMuted(micMuted.current);
      await provider.connect({
        credentials,
        onEvent: (event) => onEvent(call, event),
        handleTool: (tool) => handleTool(call, tool),
      });
    } catch (problem) {
      if (
        call.controller.signal.aborted ||
        (active.current && active.current !== call)
      )
        return;
      setError(
        call.provider && !call.gptLive
          ? "Could not connect to Mara. Check your microphone and internet connection, then try again."
          : problem instanceof Error
            ? problem.message
            : "Could not start Mara’s session.",
      );
      updateState(call, "ended", "connection_error");
    }
  }

  return {
    state,
    canInjectDemoEvents: !active.current?.gptLive,
    dismissed,
    muted,
    turns,
    error,
    effects: effects.flatMap(({ id, actions }) =>
      actions.map((action) => ({
        id: `${id}:${action}`,
        label: VEHICLE_LABELS[action],
      })),
    ),
    toast,
    cameraAlert,
    start,
    close(reason: EndReason = "user_request") {
      const call = active.current;
      if (reason === "safe_arrival" && call?.endReason) return;
      if (!send({ type: "session.end", reason })) pendingEnd.current = reason;
      else pendingEnd.current = undefined;
      if (reason === "safe_arrival" && call?.gptLive) return;
      if (reason === "safe_arrival" && call && call.state !== "connecting") {
        closeAfterReply(call, reason);
        return;
      }
      setState("ended");
      if (reason === "user_request") setDismissed(true);
      if (call) return closeTransport(call, reason);
    },
    drop() {
      if (active.current)
        return closeTransport(active.current, "transport_lost");
    },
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
