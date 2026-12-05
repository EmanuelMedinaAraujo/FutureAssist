import type { EscalationIncident } from "./escalation.js";

export interface CompanionProfile {
  name: string;
  optIn: boolean;
}

export interface ContactSettings {
  firstName: string;
  relation: string;
  enabled: boolean;
}

export interface SavedContact extends ContactSettings {
  id: string;
  priority: number;
  telegramLinked: boolean;
}

export interface PhraseSettings {
  deterrent: string;
  alertFriends: string;
  end: string;
}

export interface MemoryEntry {
  id: number;
  text: string;
  source: "demo" | "session";
  createdAt: number;
}

export interface SessionEntry {
  id: string;
  startedAt: number;
  endedAt: number | null;
  outcome:
    | "active"
    | "safe_arrival"
    | "user_request"
    | "contact_acknowledged"
    | "unanswered";
  escalation: EscalationIncident | null;
  summary: string[];
}

export interface CompanionSettings {
  profile: CompanionProfile;
  contacts: SavedContact[];
  phrases: PhraseSettings;
  memories: MemoryEntry[];
  sessions: SessionEntry[];
  telegramEnabled: boolean;
}
