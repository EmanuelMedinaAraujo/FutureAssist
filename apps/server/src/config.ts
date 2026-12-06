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

const environmentSchema = z.object({
  PORT: z.coerce.number().int().min(1).max(65535).default(8080),
  VOICE_PROVIDER: z
    .enum([
      "elevenlabs",
      "openai",
      "gemini",
      "gpt-live",
    ] satisfies VoiceProviderName[])
    .default("gemini"),
  ELEVENLABS_API_KEY: optionalSecret,
  ELEVENLABS_VOICE_ID: optionalSecret,
  ELEVENLABS_REALTIME_MODEL: z
    .enum(elevenLabsRealtimeModels)
    .default(elevenLabsRealtimeModels[0]),
  OPENAI_API_KEY: optionalSecret,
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
    voiceProvider: env.VOICE_PROVIDER,
    elevenLabsApiKey: env.ELEVENLABS_API_KEY,
    elevenLabsVoiceId: env.ELEVENLABS_VOICE_ID,
    elevenLabsRealtimeModel: env.ELEVENLABS_REALTIME_MODEL,
    openAiApiKey: env.OPENAI_API_KEY,
    geminiApiKey: env.GEMINI_API_KEY,
    geminiLiveModel: env.GEMINI_LIVE_MODEL,
    geminiVoice: env.GEMINI_VOICE,
    telegramBotToken: env.TELEGRAM_BOT_TOKEN,
  };
}
