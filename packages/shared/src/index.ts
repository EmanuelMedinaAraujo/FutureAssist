import type { ElevenLabsRealtimeModel } from "./agent-config.js";
import type {
  EscalationClientMessage,
  EscalationServerMessage,
} from "./escalation.js";
import type { SessionInput, SessionOutput } from "./session.js";
import type { SimulationInput, SimulationOutput } from "./simulation.js";
import type { VehicleClientMessage, VehicleServerMessage } from "./vehicle.js";
import type {
  VoiceProviderName,
  VoiceStateMessage,
  VoiceTranscriptMessage,
} from "./voice.js";

export * from "./agent-config.js";
export * from "./escalation.js";
export * from "./session.js";
export * from "./settings.js";
export * from "./simulation.js";
export * from "./vehicle.js";
export * from "./voice.js";

/** Server-only startup configuration. */
export interface ServerConfig {
  port: number;
  bindHost?: string;
  voiceProvider: VoiceProviderName;
  elevenLabsApiKey?: string;
  elevenLabsVoiceId?: string;
  elevenLabsRealtimeModel: ElevenLabsRealtimeModel;
  openAiApiKey?: string;
  openAiOrganization?: string;
  openAiProject?: string;
  gptLive?: { origin?: string; maxSessions: number; startsPerMinute: number };
  geminiApiKey?: string;
  geminiLiveModel: string;
  geminiVoice: string;
  telegramBotToken?: string;
}

export type PreflightStatus = "ok" | "warn" | "error" | "pending";

export interface PreflightCheck {
  id: "server" | "voice-key" | "assistant-agent";
  status: PreflightStatus;
  hint: string;
}

export interface PreflightResponse {
  checks: PreflightCheck[];
}

export interface VoiceProviderOption {
  id: VoiceProviderName;
  model: string;
  configured: boolean;
}

export interface VoicePreflightResponse extends PreflightResponse {
  provider: VoiceProviderName;
  providers: VoiceProviderOption[];
}

export interface HeartbeatMessage {
  type: "heartbeat";
  timestamp: number;
}

export type ClientMessage =
  | HeartbeatMessage
  | VoiceTranscriptMessage
  | VoiceStateMessage
  | SessionInput
  | SimulationInput
  | VehicleClientMessage
  | EscalationClientMessage;

export type ServerMessage =
  | {
      type: "hello";
      clientId: string;
      heartbeatIntervalMs: number;
      resumed?: boolean;
    }
  | HeartbeatMessage
  | ({ type: "preflight" } & PreflightResponse)
  | SessionOutput
  | SimulationOutput
  | VehicleServerMessage
  | EscalationServerMessage
  | { type: "voice.live_transcript"; turnId: string; text: string }
  | { type: "voice.live_camera"; camera: string }
  | { type: "voice.live_turn_end"; turnId: string }
  | { type: "voice.live_error"; message: string }
  | { type: "error"; code: "invalid_message"; message: string };
