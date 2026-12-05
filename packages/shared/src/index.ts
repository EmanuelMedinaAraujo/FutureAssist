import type {
  VoiceProviderName,
  VoiceStateMessage,
  VoiceTranscriptMessage,
} from "./voice.js";

export * from "./agent-config.js";
export * from "./voice.js";

/** Server-only startup configuration. */
export interface ServerConfig {
  port: number;
  voiceProvider: VoiceProviderName;
  elevenLabsApiKey?: string;
  elevenLabsVoiceId?: string;
  openAiApiKey?: string;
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

export interface HeartbeatMessage {
  type: "heartbeat";
  timestamp: number;
}

export type ClientMessage =
  | HeartbeatMessage
  | VoiceTranscriptMessage
  | VoiceStateMessage;

// Add server transcript and escalation events when those services are connected.
export type ServerMessage =
  | { type: "hello"; clientId: string; heartbeatIntervalMs: number }
  | HeartbeatMessage
  | ({ type: "preflight" } & PreflightResponse)
  | { type: "error"; code: "invalid_message"; message: string };
