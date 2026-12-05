export type EscalationReason =
  | "connection_lost"
  | "no_response"
  | "code_phrase"
  | "explicit_request";

export interface WalkLocation {
  x: number;
  z: number;
  label: string;
}

export type AlertStatus =
  | "ringing"
  | "acknowledged"
  | "declined"
  | "timed_out"
  | "cancelled";

export interface FriendAlert {
  id: string;
  incidentId: string;
  contactId: string;
  firstName: string;
  userName: string;
  location?: WalkLocation;
  status: AlertStatus;
}

export type SafetyNotice =
  | { type: "covert"; text: string }
  | { type: "open"; text: string };

export type EscalationClientMessage =
  | {
      type: "escalation.response";
      id: string;
      response: "acknowledged" | "declined";
    }
  | { type: "escalation.request"; firstName: string }
  | ({ type: "escalation.location" } & WalkLocation);

export type EscalationServerMessage =
  | { type: "escalation.phone"; alert: FriendAlert }
  | { type: "escalation.notice"; notice: SafetyNotice };

export interface EscalationIncident {
  id: string;
  sessionId: string;
  userName: string;
  reason: EscalationReason;
  location?: WalkLocation;
  status: "alerting" | "acknowledged" | "unanswered" | "resolved";
  timeline: {
    at: number;
    event:
      | "started"
      | "ringing"
      | "timed_out"
      | "declined"
      | "acknowledged"
      | "unanswered"
      | "resolved";
    contact?: string;
    channel?: string;
  }[];
}
