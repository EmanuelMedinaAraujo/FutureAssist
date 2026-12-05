import type {
  AlertStatus,
  EscalationIncident,
  WalkLocation,
} from "@night-companion/shared";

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
