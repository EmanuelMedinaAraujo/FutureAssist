import type {
  PreflightCheck,
  PreflightResponse,
  ServerConfig,
} from "@night-companion/shared";
import { openAiCredentials, openAiHeaders } from "./openai-headers.js";

const KEY_CACHE_MS = 60_000;
const TRANSIENT_CACHE_MS = 5_000;
const PROVIDER_TIMEOUT_MS = 5_000;

export function createPreflight(
  config: ServerConfig,
  request: typeof fetch = fetch,
  assistantCheck: () => PreflightCheck | Promise<PreflightCheck> = () => ({
    id: "assistant-agent",
    status: "error",
    hint: "Mara has not been provisioned. Check server startup logs.",
  }),
) {
  const provider = {
    elevenlabs: {
      name: "ElevenLabs",
      variable: "ELEVENLABS_API_KEY",
      permission: "Agents access",
      url: "https://api.elevenlabs.io/v1/convai/agents?page_size=1",
      key: config.elevenLabsApiKey,
      headers: (key: string) => new Headers({ "xi-api-key": key }),
    },
    openai: {
      name: "OpenAI",
      variable: "OPENAI_API_KEY",
      permission: "Models read access",
      url: "https://api.openai.com/v1/models",
      key: config.openAiApiKey,
      headers: (key: string) =>
        new Headers(openAiHeaders(openAiCredentials(key, config))),
    },
    gemini: {
      name: "Gemini",
      variable: "GEMINI_API_KEY",
      permission: "Gemini Developer API access",
      url: `https://generativelanguage.googleapis.com/v1beta/models/${config.geminiLiveModel}`,
      key: config.geminiApiKey,
      headers: (key: string) => new Headers({ "x-goog-api-key": key }),
    },
  }[config.voiceProvider === "gpt-live" ? "openai" : config.voiceProvider];

  let cached: { check: PreflightCheck; expiresAt: number } | undefined;
  let pending: Promise<PreflightCheck> | undefined;

  const voiceCheck = (
    status: PreflightCheck["status"],
    hint: string,
  ): PreflightCheck => ({
    id: "voice-key",
    status,
    hint,
  });

  async function validateVoiceKey(): Promise<PreflightCheck> {
    if (!provider.key) {
      return voiceCheck(
        "error",
        `Add ${provider.variable} to .env and restart the server.`,
      );
    }

    try {
      const response = await request(provider.url, {
        method: "GET",
        headers: provider.headers(provider.key),
        redirect: "error",
        signal: AbortSignal.timeout(PROVIDER_TIMEOUT_MS),
      });
      void response.body?.cancel().catch(() => undefined);

      if (response.ok)
        return voiceCheck("ok", `${provider.name} accepted the key.`);
      if (
        response.status === 401 ||
        (config.voiceProvider === "gemini" && response.status === 400)
      ) {
        return voiceCheck(
          "error",
          `${provider.name} rejected the key. Replace ${provider.variable} in .env and restart.`,
        );
      }
      if (config.voiceProvider === "gemini" && response.status === 404) {
        return voiceCheck(
          "error",
          "Gemini could not find the model. Check GEMINI_LIVE_MODEL in .env and restart.",
        );
      }
      if (response.status === 403) {
        return voiceCheck(
          "error",
          `The ${provider.name} key needs ${provider.permission}. Update its permissions, then retry in a minute.`,
        );
      }
      return voiceCheck(
        "warn",
        `${provider.name} returned HTTP ${response.status}. Try again in a few seconds.`,
      );
    } catch {
      return voiceCheck(
        "warn",
        `Couldn't reach ${provider.name}. Check the server's internet connection and retry.`,
      );
    }
  }

  function checkVoiceKey(): Promise<PreflightCheck> {
    if (cached && Date.now() < cached.expiresAt)
      return Promise.resolve(cached.check);
    pending ??= validateVoiceKey().then((check) => {
      const ttl = check.status === "warn" ? TRANSIENT_CACHE_MS : KEY_CACHE_MS;
      cached = { check, expiresAt: Date.now() + ttl };
      pending = undefined;
      return check;
    });
    return pending;
  }

  return async function preflight(): Promise<PreflightResponse> {
    const voice = await checkVoiceKey();
    return {
      checks: [
        { id: "server", status: "ok", hint: "Car services are online." },
        voice,
        config.voiceProvider === "elevenlabs" && voice.status === "ok"
          ? await assistantCheck()
          : {
              id: "assistant-agent",
              status: voice.status === "ok" ? "ok" : "error",
              hint:
                voice.status === "ok"
                  ? config.voiceProvider === "gemini"
                    ? `Mara is configured for Gemini Live (${config.geminiLiveModel}).`
                    : config.voiceProvider === "gpt-live"
                      ? "Mara is configured for GPT-Live 1.1. Start a call to check voice access."
                      : "Mara is configured for OpenAI Realtime."
                  : voice.hint,
            },
      ],
    };
  };
}
