import {
  type ServerConfig,
  type VoiceProviderName,
  type VoiceProviderOption,
  voiceProviderNames,
} from "@night-companion/shared";
import { z } from "zod";
import { liveModel } from "./live/api.js";

const selection = z.object({ provider: z.enum(voiceProviderNames).optional() });

export function selectedProvider(
  config: ServerConfig,
  query: unknown,
  defaultProvider: VoiceProviderName = config.voiceProvider,
) {
  const parsed = selection.safeParse(query);
  if (!parsed.success) return undefined;
  const provider = parsed.data.provider ?? defaultProvider;
  if (provider === "openai" && config.voiceProvider !== "openai")
    return undefined;
  return provider;
}

export function voiceOptions(config: ServerConfig): VoiceProviderOption[] {
  const options: VoiceProviderOption[] = [
    {
      id: "gemini",
      model: config.geminiLiveModel,
      configured: Boolean(config.geminiApiKey),
    },
    {
      id: "elevenlabs",
      model: config.elevenLabsRealtimeModel,
      configured: Boolean(config.elevenLabsApiKey),
    },
    {
      id: "gpt-live",
      model: liveModel,
      configured: Boolean(config.openAiApiKey),
    },
  ];
  if (config.voiceProvider === "openai")
    options.push({
      id: "openai",
      model: "gpt-realtime-2.1",
      configured: Boolean(config.openAiApiKey),
    });
  return options;
}
