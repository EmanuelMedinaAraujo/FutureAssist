import type {
  AlertStatus,
  EscalationIncident,
  WalkLocation,
} from "@night-companion/shared";

// must match SafetyHooks in packages/shared/src/session.ts
export interface SafetyHooks {
  sessionStarted(s: { sessionId: string; userName: string }): void;
  sessionEnded(
    sessionId: string,
    reason: "safe_arrival" | "user_request",
  ): void;
  connectionLost(sessionId: string): void;
  reconnected(sessionId: string): void;
  silenceUnanswered(sessionId: string): void;
  alertFriends(
    sessionId: string,
    trigger: "code_phrase" | "explicit_request",
  ): void;
  locationUpdate(
    sessionId: string,
    loc: { x: number; z: number; label: string },
  ): void;
}

export interface EscalationContact {
  id: string;
  firstName: string;
  priority: number;
  enabled: boolean;
  telegramChatId: string | null;
}

type Response = "acknowledged" | "declined";

export type AlertResolution = Exclude<AlertStatus, "ringing">;

export interface AlertHandle {
  cancel(status: AlertResolution): void;
  locationUpdate?(location: WalkLocation): void;
}

export interface EscalationChannel {
  name: string;
  alert(
    contact: EscalationContact,
    incident: Readonly<EscalationIncident>,
    respond: (response: Response) => void,
  ): AlertHandle | undefined;
}

export interface SafetyClock {
  now(): number;
  schedule(fn: () => void, delayMs: number): () => void;
}
