import type { VehicleAction } from "./agent-config.js";

type RuleSettings = {
  id: string;
  phrases: readonly string[];
  keywords?: readonly string[];
  threshold: number;
  cooldownMs: number;
};

export type TranscriptRule = RuleSettings &
  (
    | { kind: "vehicle"; action: VehicleAction }
    | { kind: "deterrent" }
    | { kind: "alert_friends" }
  );

export type ActionStatus = "done" | "denied";

export type VehicleClientMessage =
  | { type: "vehicle.result"; id: string; status: ActionStatus }
  | { type: "vehicle.tool"; id: string; action: VehicleAction };

export type VehicleServerMessage =
  | { type: "vehicle.command"; id: string; actions: readonly VehicleAction[] }
  | { type: "vehicle.tool_result"; id: string; status: ActionStatus }
  | { type: "voice.action_result"; action: VehicleAction; status: ActionStatus }
  | { type: "voice.deterrent_triggered" }
  | { type: "escalation.requested"; ruleId: string };

export function formatActionResult(
  action: VehicleAction,
  status: ActionStatus,
) {
  return `[ACTION_RESULT action=${action} status=${status}]`;
}
