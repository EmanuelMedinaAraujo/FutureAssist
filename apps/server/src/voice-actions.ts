import { randomUUID } from "node:crypto";
import type {
  ActionStatus,
  ClientMessage,
  ServerMessage,
  VehicleAction,
} from "@night-companion/shared";
import { CLASSIFY_TIMEOUT_MS } from "./semantic-phrase.js";
import {
  createVoiceMatcher,
  type TranscriptMatch,
} from "./transcript-matcher.js";

const defaultMatcher = createVoiceMatcher();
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
    match = defaultMatcher.match,
    matchSemantic,
    alertFriends,
    onMatch,
    onResult,
  }: {
    match?: typeof defaultMatcher.match;
    matchSemantic?: typeof defaultMatcher.matchSemantic;
    alertFriends?: () => void;
    onMatch?: (match: TranscriptMatch) => void;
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
  const pendingTools = new Map<
    string,
    {
      action: VehicleAction;
      finish: (request?: VehicleRequest) => void;
    }
  >();
  let latest: readonly VehicleRequest[] = [];
  let generation = 0;
  let transcriptVersion = 0;
  let pendingClassification: AbortController | undefined;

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

  function applyMatch(found: TranscriptMatch) {
    const { rule } = found;
    onMatch?.(found);
    const now = Date.now();
    if (now < (cooldowns.get(rule.id) ?? 0)) return previous.get(rule.id);
    cooldowns.set(rule.id, now + rule.cooldownMs);
    if (rule.kind === "alert_friends") {
      alertFriends?.();
      return;
    }

    const actions: VehicleAction[] =
      rule.kind === "vehicle" ? [rule.action] : ["flash_lights", "honk"];
    const result = command(actions);
    const request = { actions, at: now, result };
    previous.set(rule.id, request);
    const current = generation;
    void result.then((status) => {
      if (current !== generation) return;
      if (rule.kind === "vehicle")
        send({ type: "voice.action_result", action: rule.action, status });
      else if (status === "done") send({ type: "voice.deterrent_triggered" });
    });
    return request;
  }

  function onTranscript(text: string, lexicalOnly = false) {
    const current = generation;
    const version = ++transcriptVersion;
    latest = [];
    const immediate = match(text);
    const requests: VehicleRequest[] = [];

    function complete(matches: readonly TranscriptMatch[], final: boolean) {
      if (current !== generation) return;
      for (const found of matches) {
        const request = applyMatch(found);
        if (request) requests.push(request);
      }
      // Only the newest turn can pair its requests with a vehicle tool.
      if (version !== transcriptVersion) return;
      latest = requests;
      for (const { action, finish } of pendingTools.values()) {
        const request = latest.find((candidate) =>
          matchesTool(candidate, action),
        );
        if (request || final) finish(request);
      }
    }

    const controller = new AbortController();
    const result =
      pendingClassification || lexicalOnly
        ? undefined
        : matchSemantic?.(text, controller.signal, immediate);
    complete(immediate, !result);
    if (!result) return;

    pendingClassification = controller;
    function resolved(found: readonly TranscriptMatch[] = []) {
      if (pendingClassification === controller)
        pendingClassification = undefined;
      if (!controller.signal.aborted) complete(found, true);
    }
    void result.then(resolved, () => resolved());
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
    // A meaning check still running may yet confirm the request: wait for it.
    const deadline = Date.now() + TOOL_EARLY_MS + CLASSIFY_TIMEOUT_MS + 250;
    const expire = () => {
      if (pendingClassification && Date.now() < deadline) {
        timer = setTimeout(expire, 100);
        return;
      }
      finish();
    };
    let timer = setTimeout(expire, TOOL_EARLY_MS);
    pendingTools.set(id, { action, finish });
    const request = latest.find((candidate) => matchesTool(candidate, action));
    if (request) finish(request);
  }

  function cancelClassification() {
    pendingClassification?.abort();
    pendingClassification = undefined;
  }

  function rememberTurn(id: string) {
    if (seenTurns.has(id)) return false;
    seenTurns.add(id);
    if (seenTurns.size > 256) {
      const oldest = seenTurns.values().next();
      if (!oldest.done) seenTurns.delete(oldest.value);
    }
    return true;
  }

  return {
    verifiedTranscript(turnId: string, text: string) {
      if (rememberTurn(turnId)) onTranscript(text, true);
    },
    handle(message: ClientMessage) {
      switch (message.type) {
        case "voice.transcript":
          if (
            message.role !== "user" ||
            message.source !== "microphone" ||
            message.final !== true ||
            !rememberTurn(message.turnId)
          )
            return;
          onTranscript(message.text);
          break;
        case "vehicle.result":
          pendingVehicle.get(message.id)?.(message.status);
          break;
        case "vehicle.tool":
          onTool(message.id, message.action);
          break;
      }
    },
    cancelClassification,
    clear() {
      generation++;
      cancelClassification();
      for (const { finish } of pendingTools.values()) finish();
      pendingTools.clear();
      for (const finish of pendingVehicle.values()) finish("denied");
      latest = [];
      previous.clear();
      seenTurns.clear();
      cooldowns.clear();
    },
  };
}
