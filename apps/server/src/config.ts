import {
  elevenLabsRealtimeModels,
  type ServerConfig,
  type VoiceProviderName,
} from "@night-companion/shared";
import { z } from "zod";

const optionalSecret = z
  .string()
  .trim()
  .optional()
  .transform((value) => value || undefined);
const optionalIdentifier = optionalSecret.refine(
  (value) => !value || /^[A-Za-z0-9_-]{1,128}$/u.test(value),
);
const origin = optionalSecret.refine((value) => {
  if (!value) return true;
  try {
    const url = new URL(value);
    return url.origin === value && ["http:", "https:"].includes(url.protocol);
  } catch {
    return false;
  }
});

const environmentSchema = z.object({
  PORT: z.coerce.number().int().min(1).max(65535).default(8080),
  BIND_HOST: optionalSecret,
  VOICE_PROVIDER: z
    .enum([
      "elevenlabs",
      "openai",
      "gemini",
      "gpt-live",
    ] satisfies VoiceProviderName[])
    .default("gpt-live"),
  ELEVENLABS_API_KEY: optionalSecret,
  ELEVENLABS_VOICE_ID: optionalSecret,
  ELEVENLABS_REALTIME_MODEL: z
    .enum(elevenLabsRealtimeModels)
    .default(elevenLabsRealtimeModels[0]),
  OPENAI_API_KEY: optionalSecret,
  OPENAI_ORGANIZATION_ID: optionalIdentifier,
  OPENAI_PROJECT_ID: optionalIdentifier,
  GPT_LIVE_ORIGIN: origin,
  GPT_LIVE_MAX_SESSIONS: z.coerce.number().int().min(1).max(500).default(4),
  GPT_LIVE_STARTS_PER_MINUTE: z.coerce
    .number()
    .int()
    .min(1)
    .max(3000)
    .default(12),
  GEMINI_API_KEY: optionalSecret,
  GEMINI_LIVE_MODEL: optionalSecret
    .refine((value) => !value || /^[\w.-]+$/.test(value))
    .transform((value) => value ?? "gemini-4-live"),
  GEMINI_VOICE: optionalSecret.transform((value) => value ?? "Sulafat"),
  TELEGRAM_BOT_TOKEN: optionalSecret,
});

export class ConfigError extends Error {}

export function parseConfig(environment: NodeJS.ProcessEnv): ServerConfig {
  const parsed = environmentSchema.safeParse(environment);
  if (!parsed.success) {
    const fields = parsed.error.issues
      .map((issue) => issue.path.join("."))
      .join(", ");
    throw new ConfigError(
      `Check these environment settings: ${fields}. See .env.example.`,
    );
  }

  const env = parsed.data;
  return {
    port: env.PORT,
    bindHost: env.BIND_HOST,
    voiceProvider: env.VOICE_PROVIDER,
    elevenLabsApiKey: env.ELEVENLABS_API_KEY,
    elevenLabsVoiceId: env.ELEVENLABS_VOICE_ID,
    elevenLabsRealtimeModel: env.ELEVENLABS_REALTIME_MODEL,
    openAiApiKey: env.OPENAI_API_KEY,
    openAiOrganization: env.OPENAI_ORGANIZATION_ID,
    openAiProject: env.OPENAI_PROJECT_ID,
    gptLive:
      env.VOICE_PROVIDER === "gpt-live"
        ? {
            origin: env.GPT_LIVE_ORIGIN,
            maxSessions: env.GPT_LIVE_MAX_SESSIONS,
            startsPerMinute: env.GPT_LIVE_STARTS_PER_MINUTE,
          }
        : undefined,
    geminiApiKey: env.GEMINI_API_KEY,
    geminiLiveModel: env.GEMINI_LIVE_MODEL,
    geminiVoice: env.GEMINI_VOICE,
    telegramBotToken: env.TELEGRAM_BOT_TOKEN,
  };
}
