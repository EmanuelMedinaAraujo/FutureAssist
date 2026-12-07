import { describe, expect, it } from "vitest";
import { ConfigError, parseConfig } from "./config.js";

describe("parseConfig", () => {
  it("defaults to port 8080 and ElevenLabs Max with no credentials", () => {
    expect(parseConfig({})).toEqual({
      port: 8080,
      voiceProvider: "elevenlabs",
      gptLive: { maxSessions: 4, startsPerMinute: 12 },
      elevenLabsRealtimeModel: "eleven_realtime_v1_max",
      geminiLiveModel: "gemini-4-live",
      geminiVoice: "Sulafat",
    });
  });

  it("parses the selected provider and optional credentials", () => {
    expect(
      parseConfig({
        PORT: "9000",
        BIND_HOST: "127.0.0.1",
        VOICE_PROVIDER: "openai",
        ELEVENLABS_REALTIME_MODEL: "eleven_realtime_v1_max",
        ELEVENLABS_API_KEY: " ",
        OPENAI_API_KEY: " sample-openai-key ",
        TELEGRAM_BOT_TOKEN: "sample-bot-token",
      }),
    ).toEqual({
      port: 9000,
      bindHost: "127.0.0.1",
      voiceProvider: "openai",
      gptLive: { maxSessions: 4, startsPerMinute: 12 },
      elevenLabsRealtimeModel: "eleven_realtime_v1_max",
      geminiLiveModel: "gemini-4-live",
      geminiVoice: "Sulafat",
      openAiApiKey: "sample-openai-key",
      telegramBotToken: "sample-bot-token",
    });
  });

  it("rejects an unsupported ElevenLabs realtime model", () => {
    expect(() =>
      parseConfig({ ELEVENLABS_REALTIME_MODEL: "unsupported" }),
    ).toThrow("ELEVENLABS_REALTIME_MODEL");
  });

  it("scopes GPT-Live credentials and validates deployment limits", () => {
    expect(
      parseConfig({
        VOICE_PROVIDER: "gpt-live",
        OPENAI_ORGANIZATION_ID: "org-demo",
        OPENAI_PROJECT_ID: "proj_demo",
        GPT_LIVE_ORIGIN: "https://companion.example.net",
        GPT_LIVE_MAX_SESSIONS: "8",
        GPT_LIVE_STARTS_PER_MINUTE: "20",
      }),
    ).toMatchObject({
      openAiOrganization: "org-demo",
      openAiProject: "proj_demo",
      gptLive: {
        origin: "https://companion.example.net",
        maxSessions: 8,
        startsPerMinute: 20,
      },
    });
    expect(() =>
      parseConfig({ GPT_LIVE_ORIGIN: "https://companion.example.net/path" }),
    ).toThrow("GPT_LIVE_ORIGIN");
    expect(() => parseConfig({ GPT_LIVE_MAX_SESSIONS: "0" })).toThrow(
      "GPT_LIVE_MAX_SESSIONS",
    );
  });

  it.each(["0", "NaN", "65536", "8080.5", ""])(
    "rejects invalid port %j",
    (PORT) => {
      expect(() => parseConfig({ PORT })).toThrow(ConfigError);
    },
  );

  it("reports field names without echoing invalid values or credentials", () => {
    expect(() =>
      parseConfig({
        VOICE_PROVIDER: "incorrect-provider",
        ELEVENLABS_API_KEY: "sample-private-key",
      }),
    ).toThrow(
      /^Check these environment settings: VOICE_PROVIDER\. See \.env\.example\.$/,
    );
  });
});
