import { describe, expect, it } from "vitest";
import { ConfigError, parseConfig } from "./config.js";

describe("parseConfig", () => {
  it("defaults to port 8080 and ElevenLabs with no credentials", () => {
    expect(parseConfig({})).toEqual({
      port: 8080,
      voiceProvider: "elevenlabs",
      elevenLabsRealtimeModel: "eleven_realtime_v1_mini",
      geminiLiveModel: "gemini-4-live",
      geminiVoice: "Sulafat",
    });
  });

  it("parses the selected provider and optional credentials", () => {
    expect(
      parseConfig({
        PORT: "9000",
        VOICE_PROVIDER: "openai",
        ELEVENLABS_REALTIME_MODEL: "eleven_realtime_v1_max",
        ELEVENLABS_API_KEY: " ",
        OPENAI_API_KEY: " sample-openai-key ",
        TELEGRAM_BOT_TOKEN: "sample-bot-token",
      }),
    ).toEqual({
      port: 9000,
      voiceProvider: "openai",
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
