import { randomUUID } from "node:crypto";
import type {
  ActionStatus,
  ClientMessage,
  ServerMessage,
  VehicleAction,
} from "@night-companion/shared";
import { createTranscriptMatcher } from "./transcript-matcher.js";

const defaultMatcher = createTranscriptMatcher();
const TOOL_EARLY_MS = 1500;
const TOOL_LATE_MS = 5000;
const VEHICLE_TIMEOUT_MS = 3000;

type VehicleRequest = {
  actions: readonly VehicleAction[];
  at: number;
  result: Promise<ActionStatus>;
};

export function createVoiceActions(
  send: (message: ServerMessage) => void,
  applyVehicle?: (actions: readonly VehicleAction[]) => void,
  {
    match = defaultMatcher,
    alertFriends,
    onResult,
  }: {
    match?: typeof defaultMatcher;
    alertFriends?: () => void;
    onResult?: (
      id: string,
      actions: readonly VehicleAction[],
      status: ActionStatus,
    ) => void;
  } = {},
) {
  const seenTurns = new Set<string>();
  const cooldowns = new Map<string, number>();
  const previous = new Map<string, VehicleRequest>();
  const pendingVehicle = new Map<string, (status: ActionStatus) => void>();
  const pendingTools = new Map<string, (request?: VehicleRequest) => void>();
  let latest: VehicleRequest | undefined;
  let generation = 0;

  function command(actions: readonly VehicleAction[]) {
    const id = randomUUID();
    return new Promise<ActionStatus>((resolve) => {
      function finish(status: ActionStatus) {
        clearTimeout(timer);
        pendingVehicle.delete(id);
        if (status === "done") applyVehicle?.(actions);
        onResult?.(id, actions, status);
        resolve(status);
      }
      const timer = setTimeout(() => finish("denied"), VEHICLE_TIMEOUT_MS);
      pendingVehicle.set(id, finish);
      send({ type: "vehicle.command", id, actions });
    });
  }

  function onTranscript(text: string) {
    const rule = match(text);
    latest = undefined;
    if (!rule) return;

    const now = Date.now();
    if (now < (cooldowns.get(rule.id) ?? 0)) {
      latest = previous.get(rule.id);
      return;
    }
    cooldowns.set(rule.id, now + rule.cooldownMs);
    if (rule.kind === "alert_friends") {
      alertFriends?.();
      return;
    }

    const actions: VehicleAction[] =
      rule.kind === "vehicle" ? [rule.action] : ["flash_lights", "honk"];
    const result = command(actions);
    latest = { actions, at: now, result };
    previous.set(rule.id, latest);
    const current = generation;
    void result.then((status) => {
      if (current !== generation) return;
      if (rule.kind === "vehicle")
        send({ type: "voice.action_result", action: rule.action, status });
      else if (status === "done") send({ type: "voice.deterrent_triggered" });
    });
  }

  function matchesTool(
    request: VehicleRequest | undefined,
    action: VehicleAction,
  ): request is VehicleRequest {
    return (
      request?.actions.includes(action) === true &&
      Date.now() - request.at <= TOOL_LATE_MS
    );
  }

  function onTool(id: string, action: VehicleAction) {
    if (pendingTools.has(id)) return;
    const current = generation;
    let finished = false;
    function finish(candidate?: VehicleRequest) {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      const result = matchesTool(candidate, action)
        ? candidate.result
        : Promise.resolve("denied" as const);
      void result.then((status) => {
        if (current === generation) {
          pendingTools.delete(id);
          send({ type: "vehicle.tool_result", id, status });
        }
      });
    }
    const timer = setTimeout(finish, TOOL_EARLY_MS);
    pendingTools.set(id, finish);
    if (matchesTool(latest, action)) finish(latest);
  }

  return {
    handle(message: ClientMessage) {
      switch (message.type) {
        case "voice.transcript":
          if (
            message.role !== "user" ||
            message.source !== "microphone" ||
            message.final !== true ||
            seenTurns.has(message.turnId)
          )
            return;
          seenTurns.add(message.turnId);
          if (seenTurns.size > 256) {
            const oldest = seenTurns.values().next();
            if (!oldest.done) seenTurns.delete(oldest.value);
          }
          onTranscript(message.text);
          for (const finish of pendingTools.values()) finish(latest);
          break;
        case "vehicle.result":
          pendingVehicle.get(message.id)?.(message.status);
          break;
        case "vehicle.tool":
          onTool(message.id, message.action);
          break;
      }
    },
    clear() {
      generation++;
      for (const finish of pendingTools.values()) finish();
      pendingTools.clear();
      for (const finish of pendingVehicle.values()) finish("denied");
      latest = undefined;
      previous.clear();
      seenTurns.clear();
      cooldowns.clear();
    },
  };
}
