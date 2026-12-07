import type {
  agentConfig,
  DynamicVariables,
  VehicleAction,
  VoiceToolName,
} from "./agent-config.js";
import type { SessionState } from "./session.js";
import type { ActionStatus } from "./vehicle.js";

export const voiceProviderNames = [
  "gemini",
  "elevenlabs",
  "gpt-live",
  "openai",
] as const;
export type VoiceProviderName = (typeof voiceProviderNames)[number];
export type VoiceState = "connecting" | "listening" | "speaking" | "ended";
export type Urgency = "low" | "medium" | "high";
export type Direction =
  | "behind_left"
  | "behind_right"
  | "ahead_left"
  | "ahead_right"
  | "left"
  | "right"
  | "behind"
  | "ahead";

export interface SceneContext {
  session_state?: SessionState | null;
  lighting?: string | null;
  person_count?: number | null;
  landmark?: string | null;
  landmark_distance_m?: number | null;
  /** Where the landmark is relative to how she sits in the car or walks. */
  landmark_direction?: Direction | null;
  /** The car cameras that can see her now; empty while she is out of view. */
  user_seen_by?: string[] | null;
}

/** A direct request for a camera view or a current sighting. */
export function requestedCamera(text: string) {
  const words =
    text
      .split(/[.!?]/u, 1)[0]
      ?.toLowerCase()
      .replace(/[’']/gu, "")
      .replace(/[^a-z ]/gu, " ")
      .replace(/\s+/gu, " ")
      .trim()
      .replace(/^mara /u, "") ?? "";
  const view =
    /^(?:(?:can|could|would) you )?(?:please )?show (?:me )?(all )?(?:the |a )?(?:(front|right|rear|left|back) )?cameras?(?: please)?$/u.exec(
      words,
    );
  if (view)
    return view[1] ? "all" : view[2] === "back" ? "rear" : (view[2] ?? "auto");
  const named =
    /^what (?:does|can) the (front|right|rear|left|back) camera see$/u.exec(
      words,
    )?.[1];
  if (named) return named === "back" ? "rear" : named;
  if (
    /^(?:(?:can|could|would) you )?(?:please )?show (?:me )?(?:the )?surroundings\b/u.test(
      words,
    ) ||
    /^(?:can you see (?:someone|anyone|somebody|anybody)|whos (?:out there|outside|around)|is (?:he|she|the person|someone) (?:gone(?: now)?|still there))$/u.test(
      words,
    )
  )
    return "auto";
}

export type AnnounceEvent =
  | { type: "arrival_offer" }
  | { type: "handover_to_phone" }
  | {
      type: "approach";
      direction: Direction | null;
      distance_m: number | null;
      behaviour: string;
      landmark?: string;
      landmark_distance_m?: number;
    }
  | {
      type: "person_moved_away";
      direction?: Direction;
      behaviour: string;
      firstNotice?: boolean;
    }
  | { type: "landmark_reached"; landmark: string }
  | { type: "silence_check_in"; attempt: 1 | 2 };

export type CovertAction =
  | { type: "deterrent_triggered" }
  | { type: "contacts_alerted"; name: string; status: "acknowledged" };

export type SessionEvent = "handover_to_phone" | "reconnected";
export type PhoneHandoverExitStatus = "ready" | "parking" | "outside";

export const formatContext = (event: SceneContext) =>
  `[CONTEXT] ${JSON.stringify(event)}`;

export function formatAnnouncement(event: AnnounceEvent, urgency: Urgency) {
  const values =
    event.type === "approach" && event.distance_m !== null
      ? { ...event, distance_m: Math.round(event.distance_m) }
      : event;
  return `[ANNOUNCE urgency=${urgency}] ${JSON.stringify(values)}`;
}

export function formatCovertAction(event: CovertAction) {
  if (event.type === "deterrent_triggered")
    return "[COVERT_ACTION deterrent_triggered]";
  if (!event.name || /[\s[\]=]/u.test(event.name)) {
    throw new Error("Contact name must be one first-name token.");
  }
  return `[COVERT_ACTION contacts_alerted name=${event.name} status=${event.status}]`;
}

export const formatSession = (
  event: SessionEvent,
  exitStatus?: PhoneHandoverExitStatus,
) => `[SESSION ${event}]${exitStatus ? ` exit_status=${exitStatus}` : ""}`;

export type VoiceToolCall = {
  id: string;
  name: VoiceToolName;
  args: Record<string, unknown>;
};

export type VoiceEvent =
  | {
      type: "userTranscript";
      turnId: string;
      text: string;
      final: boolean;
      source: "microphone";
    }
  | {
      type: "agentTranscript";
      turnId: string;
      text: string;
      correction?: boolean;
    }
  | { type: "toolCall"; call: VoiceToolCall }
  | { type: "state"; state: VoiceState; reason?: string }
  | { type: "error"; message: string; recoverable: boolean };

type VoiceSessionCredentials =
  | {
      provider: "elevenlabs";
      conversationToken: string;
      agentId: string;
      toolNames?: Partial<Record<VoiceToolName, string>>;
    }
  | { provider: "openai"; value: string; expires_at: number }
  | { provider: "gpt-live" }
  | ({
      provider: "gemini";
      token: string;
      newSessionExpireTime: string;
    } & GeminiLiveConfig);

export interface GeminiLiveConfig {
  model: string;
  voice: string;
  systemPrompt: string;
  tools: readonly (typeof agentConfig.tools)[number][];
}

export function makeGeminiLiveSetup(config: GeminiLiveConfig) {
  return {
    model: `models/${config.model}`,
    generationConfig: {
      responseModalities: ["AUDIO"],
      speechConfig: {
        languageCode: "en-US",
        voiceConfig: { prebuiltVoiceConfig: { voiceName: config.voice } },
      },
    },
    systemInstruction: { parts: [{ text: config.systemPrompt }] },
    tools: [
      {
        functionDeclarations: config.tools.map(
          ({ name, description, parameters }) => ({
            name,
            description,
            parametersJsonSchema: parameters,
          }),
        ),
      },
    ],
    realtimeInputConfig: {
      automaticActivityDetection: { silenceDurationMs: 300 },
    },
    inputAudioTranscription: {},
    outputAudioTranscription: {},
  };
}

export type VoiceSessionResponse = VoiceSessionCredentials & {
  dynamicVariables: DynamicVariables;
};

export interface VoiceSession {
  credentials: VoiceSessionResponse;
  handleTool: (call: VoiceToolCall) => Promise<string>;
  onEvent: (event: VoiceEvent) => void;
}

export interface VoiceProvider {
  connect(session: VoiceSession): Promise<void>;
  end(reason?: string): Promise<void>;
  setMuted(muted: boolean): void;
  injectContext(text: string): void;
  announce(
    event: AnnounceEvent,
    urgency: Urgency,
    trackId?: string,
  ): Promise<void>;
  deliverSafetyNotice(text: string): Promise<void>;
  /** Lets the model see an image, e.g. a car camera still (JPEG data URL). */
  showImage?(dataUrl: string): void;
  confirmVehicleAction(
    action: VehicleAction,
    status: ActionStatus,
  ): Promise<void>;
  playFarewell?(): Promise<void>;
}

export const liveFarewell = "All right. Take care, and have a good night.";

export type VoiceTranscriptMessage = {
  type: "voice.transcript";
  turnId: string;
  text: string;
} & (
  | { role: "user"; source: "microphone"; final: true }
  | { role: "agent"; correction?: boolean }
);

export interface VoiceStateMessage {
  type: "voice.state";
  state: VoiceState;
  reason?: string;
}
