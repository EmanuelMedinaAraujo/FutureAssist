import {
  agentConfig,
  type DynamicVariables,
  type GeminiLiveConfig,
  makeGeminiLiveSetup,
  type PreflightCheck,
  renderSystemPrompt,
  type ServerConfig,
  type VoiceSessionResponse,
} from "@night-companion/shared";
import type { FastifyInstance } from "fastify";
import demoProfile from "./demo-profile.json" with { type: "json" };
import { elevenLabsRequest, type ProvisionedAgent } from "./elevenlabs.js";
import { openAiCredentials, openAiHeaders } from "./openai-headers.js";
import { selectedProvider } from "./voice-selection.js";

export function registerVoiceSession(
  app: FastifyInstance,
  config: ServerConfig,
  readiness: {
    agent?: ProvisionedAgent;
    check: PreflightCheck;
    prepare?: () => Promise<PreflightCheck>;
  },
  request: typeof fetch = fetch,
  dynamicVariables: () => DynamicVariables = () => demoProfile,
) {
  app.post("/api/voice/session", async (incoming, reply) => {
    reply.header("Cache-Control", "no-store");
    const provider = selectedProvider(config, incoming.query);
    if (!provider)
      return reply.code(400).send({ error: "Unknown voice provider." });
    const profile = dynamicVariables();
    const prompt = agentConfig.systemPrompt;
    if (provider === "gpt-live") {
      if (!config.openAiApiKey)
        return reply.code(503).send({
          error: "Add OPENAI_API_KEY to .env to use VOICE_PROVIDER=gpt-live.",
        });
      return {
        provider: "gpt-live",
        dynamicVariables: {
          ...profile,
          memories: "",
          contacts: "",
          end_phrase_hint: "",
        },
      } satisfies VoiceSessionResponse;
    }
    if (provider === "elevenlabs") {
      await readiness.prepare?.();
      const agent = readiness.agent;
      if (!agent || !config.elevenLabsApiKey) {
        return reply.code(503).send({ error: readiness.check.hint });
      }

      try {
        const api = elevenLabsRequest(config.elevenLabsApiKey, request);
        const query = new URLSearchParams({ agent_id: agent.agentId });
        const { token } = await api<{ token?: string }>(
          `convai/conversation/token?${query}`,
        );
        if (!token) throw new Error("Missing token");
        return {
          provider: "elevenlabs",
          conversationToken: token,
          agentId: agent.agentId,
          dynamicVariables: profile,
          ...(Object.keys(agent.toolNames).length
            ? { toolNames: agent.toolNames }
            : {}),
        } satisfies VoiceSessionResponse;
      } catch {
        return reply.code(502).send({
          error: "Could not start Mara’s ElevenLabs session. Try again.",
        });
      }
    }

    if (provider === "gemini") {
      if (!config.geminiApiKey) {
        return reply.code(503).send({
          error: "Add GEMINI_API_KEY to .env to use VOICE_PROVIDER=gemini.",
        });
      }

      const liveConfig: GeminiLiveConfig = {
        model: config.geminiLiveModel,
        voice: config.geminiVoice,
        systemPrompt: renderSystemPrompt(prompt, profile),
        tools: agentConfig.tools,
      };
      const now = Date.now();
      const newSessionExpireTime = new Date(now + 60_000).toISOString();
      try {
        const response = await request(
          "https://generativelanguage.googleapis.com/v1beta/auth_tokens",
          {
            method: "POST",
            headers: {
              "x-goog-api-key": config.geminiApiKey,
              "Content-Type": "application/json",
            },
            body: JSON.stringify({
              uses: 1,
              newSessionExpireTime,
              expireTime: new Date(now + 10 * 60_000).toISOString(),
              bidiGenerateContentSetup: makeGeminiLiveSetup(liveConfig),
            }),
            redirect: "error",
            signal: AbortSignal.timeout(8000),
          },
        );
        if (!response.ok) {
          void response.body?.cancel().catch(() => undefined);
          if (response.status === 429) {
            const retryAfter = response.headers.get("Retry-After");
            if (retryAfter) reply.header("Retry-After", retryAfter);
            return reply.code(429).send({
              error: "Gemini Live is rate-limited. Try again shortly.",
            });
          }
          throw new Error("Token request failed");
        }
        const { name } = await response.json();
        if (typeof name !== "string" || !/^auth_tokens\/\S+$/.test(name)) {
          throw new Error("Invalid Live token");
        }
        return {
          provider: "gemini",
          token: name,
          newSessionExpireTime,
          ...liveConfig,
          dynamicVariables: profile,
        } satisfies VoiceSessionResponse;
      } catch {
        return reply.code(502).send({
          error: "Could not start Mara’s Gemini Live session. Try again.",
        });
      }
    }

    if (!config.openAiApiKey) {
      return reply.code(503).send({
        error: "Add OPENAI_API_KEY to .env to use VOICE_PROVIDER=openai.",
      });
    }

    try {
      const response = await request(
        "https://api.openai.com/v1/realtime/client_secrets",
        {
          method: "POST",
          headers: {
            ...openAiHeaders(openAiCredentials(config.openAiApiKey, config)),
            "Content-Type": "application/json",
          },
          body: JSON.stringify({
            session: {
              type: "realtime",
              model: "gpt-realtime-2.1",
              instructions: renderSystemPrompt(prompt, profile),
              audio: {
                input: { transcription: { model: "gpt-transcribe" } },
              },
              tools: agentConfig.tools.map((tool) => ({
                ...tool,
                type: "function",
              })),
            },
          }),
          redirect: "error",
          signal: AbortSignal.timeout(8000),
        },
      );
      if (!response.ok) {
        void response.body?.cancel().catch(() => undefined);
        throw new Error("Secret request failed");
      }
      const { value, expires_at } = await response.json();
      if (typeof value !== "string" || typeof expires_at !== "number") {
        throw new Error("Invalid client secret");
      }
      return {
        provider: "openai",
        value,
        expires_at,
        dynamicVariables: profile,
      } satisfies VoiceSessionResponse;
    } catch {
      return reply.code(502).send({
        error: "Could not start Mara’s OpenAI Realtime session. Try again.",
      });
    }
  });
}
