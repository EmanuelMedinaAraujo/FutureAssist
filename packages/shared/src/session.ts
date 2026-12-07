import { z } from "zod";
import { endReasons } from "./agent-config.js";
import type { WalkLocation } from "./escalation.js";
import type { PhoneHandoverExitStatus } from "./voice.js";

export type SessionOutcome = EndReason | "contact_acknowledged" | "unanswered";

export interface SafetyHooks {
  sessionStarted(s: {
    sessionId: string;
    userName: string;
    simulatedOnly?: boolean;
  }): void;
  sessionEnded(sessionId: string, reason: SessionOutcome): void;
  connectionLost(sessionId: string): void; // the safety service runs the 15 s reconnect grace
  reconnected(sessionId: string): void;
  silenceUnanswered(sessionId: string): void; // after 2 unanswered check-ins
  alertFriends(
    sessionId: string,
    trigger: "code_phrase" | "explicit_request",
    firstName?: string,
  ): void;
  locationUpdate(sessionId: string, loc: WalkLocation): void;
}

export type SessionState =
  | "DRIVING"
  | "ARRIVED"
  | "ASSESSING"
  | "GUARD_MODE"
  | "OFFERED"
  | "COMPANION_CAR"
  | "COMPANION_PHONE"
  | "ENDED_SAFE"
  | "ENDED_BY_USER"
  | "DROPPED"
  | "ESCALATING"
  | "RESOLVED";

export type EndReason = (typeof endReasons)[number];

export interface GuardAssessment {
  score: number;
  threshold: number;
  factors: { label: string; value: string; points: number; weight: number }[];
}

export interface SessionSnapshot {
  sessionId: string;
  state: SessionState;
  guard?: GuardAssessment;
  startedAt?: number;
  endedAt?: number;
  onPhone: boolean;
  /** Mara is calling her phone and waits for her to pick up. */
  ringing?: boolean;
}

export function isCompanionActive(state: SessionState) {
  return state === "COMPANION_CAR" || state === "COMPANION_PHONE";
}

const requestId = z.string().min(1).max(128);
export const sessionInput = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("session.offer_response"),
    accept: z.boolean(),
  }),
  z.object({
    type: z.literal("session.call_answer"),
    accept: z.boolean(),
  }),
  z.object({
    type: z.literal("session.end"),
    reason: z.enum(endReasons),
    id: requestId.optional(),
  }),
  z.object({
    type: z.literal("session.contact_friend"),
    name: z.string().min(1).max(128),
    id: requestId,
  }),
]);

export type SessionInput = z.infer<typeof sessionInput>;
export type SessionOutput =
  | ({ type: "session.state" } & SessionSnapshot)
  | {
      type: "session.event";
      event: "handover_to_phone";
      exitStatus: PhoneHandoverExitStatus;
    }
  | { type: "session.event"; event: "reconnected" }
  | { type: "session.close_voice"; afterReply?: boolean; reason?: EndReason }
  | { type: "session.tool_result"; id: string; status: "requested" | "denied" };
