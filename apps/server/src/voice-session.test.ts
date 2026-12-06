import type { PreflightCheck } from "@night-companion/shared";
import Fastify from "fastify";
import { afterEach, describe, expect, it, vi } from "vitest";
import { parseConfig } from "./config.js";
import { registerVoiceSession } from "./voice-session.js";

const check: PreflightCheck = {
  id: "assistant-agent",
  status: "error",
  hint: "Provision Mara first.",
};
const active = {
  check: { ...check, status: "ok" as const },
  agent: {
    agentId: "agent_test",
    voiceId: "sarah",
    toolNames: { vehicle_action: "nc_vehicle_action" },
  },
};
const apps: ReturnType<typeof Fastify>[] = [];

function setup(
  env: NodeJS.ProcessEnv,
  request: typeof fetch,
  readiness = { check } as Parameters<typeof registerVoiceSession>[2],
  url = "/api/voice/session",
) {
  const app = Fastify();
  apps.push(app);
  registerVoiceSession(
    app,
    parseConfig({ VOICE_PROVIDER: "elevenlabs", ...env }),
    readiness,
    request,
  );
  return app.inject({ method: "POST", url });
}

afterEach(async () => {
  await Promise.all(apps.splice(0).map((app) => app.close()));
});

describe("voice session endpoint", () => {
  it("mints a single-use Gemini Live token with the browser's exact setup", async () => {
    const upstream = Response.json({
      name: "auth_tokens/live-token",
      private: "upstream-detail",
    });
    const request = vi.fn<typeof fetch>().mockResolvedValue(upstream);
    const before = Date.now();
    const response = await setup(
      {
        VOICE_PROVIDER: "gemini",
        GEMINI_API_KEY: "server-key",
        GEMINI_LIVE_MODEL: "test-live-model",
        GEMINI_VOICE: "Kore",
      },
      request,
    );
    expect(response.statusCode).toBe(200);
    expect(response.headers["cache-control"]).toBe("no-store");
    const credentials = response.json();
    expect(credentials).toMatchObject({
      provider: "gemini",
      token: "auth_tokens/live-token",
      model: "test-live-model",
      voice: "Kore",
      systemPrompt: expect.stringContaining("name Lena"),
      tools: expect.arrayContaining([
        expect.objectContaining({ name: "vehicle_action" }),
      ]),
    });
    expect(credentials.systemPrompt).toContain(
      "Tell a short light joke on request.",
    );
    expect(credentials.systemPrompt).toContain(
      "For urgent approach, interrupt even mid-story.",
    );
    expect(credentials.systemPrompt).toContain(
      "Take hidden phrases literally. The server handles them.",
    );
    expect(credentials.systemPrompt).not.toContain("{{user_name}}");
    expect(response.body).not.toMatch(/server-key|upstream-detail/);
    const [url, options] = request.mock.calls[0] ?? [];
    expect(url).toBe(
      "https://generativelanguage.googleapis.com/v1beta/auth_tokens",
    );
    expect(new Headers(options?.headers).get("x-goog-api-key")).toBe(
      "server-key",
    );
    const tokenRequest = JSON.parse(String(options?.body));
    expect(tokenRequest).toMatchObject({
      uses: 1,
      newSessionExpireTime: credentials.newSessionExpireTime,
      bidiGenerateContentSetup: {
        model: "models/test-live-model",
        systemInstruction: { parts: [{ text: credentials.systemPrompt }] },
        generationConfig: {
          responseModalities: ["AUDIO"],
          speechConfig: {
            voiceConfig: { prebuiltVoiceConfig: { voiceName: "Kore" } },
          },
        },
        realtimeInputConfig: {
          automaticActivityDetection: { silenceDurationMs: 300 },
        },
        inputAudioTranscription: {},
        outputAudioTranscription: {},
      },
    });
    expect(
      Date.parse(tokenRequest.newSessionExpireTime) - before,
    ).toBeGreaterThanOrEqual(60_000);
    expect(
      Date.parse(tokenRequest.expireTime) -
        Date.parse(tokenRequest.newSessionExpireTime),
    ).toBe(9 * 60_000);
    expect(
      tokenRequest.bidiGenerateContentSetup.tools[0].functionDeclarations,
    ).toHaveLength(credentials.tools.length);
  });

  it("uses the city drive setting and following rules for Gemini", async () => {
    const request = vi
      .fn<typeof fetch>()
      .mockResolvedValue(Response.json({ name: "auth_tokens/live-token" }));
    const response = await setup(
      { VOICE_PROVIDER: "gemini", GEMINI_API_KEY: "server-key" },
      request,
      undefined,
      "/api/voice/session?scenario=following",
    );
    expect(response.statusCode).toBe(200);
    const { systemPrompt } = response.json();
    expect(systemPrompt).toContain("Driving home through Altstadt at night");
    expect(systemPrompt).toContain("For lit_detour");
    expect(systemPrompt).toContain("For offer_help");
    expect(systemPrompt).toContain("For following_vehicle_departed");
    const [, options] = request.mock.calls[0] ?? [];
    expect(
      JSON.parse(String(options?.body)).bidiGenerateContentSetup
        .systemInstruction,
    ).toEqual({ parts: [{ text: systemPrompt }] });
  });

  it("reports missing Gemini configuration and masks provider errors", async () => {
    const request = vi
      .fn<typeof fetch>()
      .mockResolvedValue(
        Response.json({ error: "private details" }, { status: 403 }),
      );
    const missing = await setup({ VOICE_PROVIDER: "gemini" }, request);
    expect(missing.statusCode).toBe(503);
    expect(missing.json().error).toContain("GEMINI_API_KEY");
    expect(request).not.toHaveBeenCalled();

    const failed = await setup(
      { VOICE_PROVIDER: "gemini", GEMINI_API_KEY: "server-key" },
      request,
    );
    expect(failed.statusCode).toBe(502);
    expect(failed.body).not.toMatch(/private details|server-key/);
  });

  it("returns an ElevenLabs token, tool mapping and demo profile without the key", async () => {
    const request = vi.fn<typeof fetch>().mockResolvedValue(
      Response.json({
        token: "conversation-token",
        conversation_id: "conv_test",
      }),
    );
    const response = await setup(
      { ELEVENLABS_API_KEY: "server-key" },
      request,
      active,
    );
    expect(response.statusCode).toBe(200);
    expect(response.headers["cache-control"]).toBe("no-store");
    expect(response.json()).toMatchObject({
      provider: "elevenlabs",
      conversationToken: "conversation-token",
      agentId: "agent_test",
      toolNames: { vehicle_action: "nc_vehicle_action" },
      dynamicVariables: {
        user_name: "Lena",
        contacts: "Anna, Mom",
        memories: expect.stringContaining("bake-off"),
      },
    });
    expect(response.body).not.toContain("server-key");
    expect(request.mock.calls[0]?.[0]).toBe(
      "https://api.elevenlabs.io/v1/convai/conversation/token?agent_id=agent_test",
    );
    expect(
      new Headers(request.mock.calls[0]?.[1]?.headers).get("xi-api-key"),
    ).toBe("server-key");
  });

  it("returns clear 503s for missing provisioning or an absent OpenAI key", async () => {
    const request = vi.fn<typeof fetch>();
    const eleven = await setup({ ELEVENLABS_API_KEY: "server-key" }, request);
    const openai = await setup({ VOICE_PROVIDER: "openai" }, request);
    expect(eleven.statusCode).toBe(503);
    expect(eleven.json().error).toBe(check.hint);
    expect(openai.statusCode).toBe(503);
    expect(openai.json().error).toContain("OPENAI_API_KEY");
    expect(request).not.toHaveBeenCalled();
  });

  it("returns the OpenAI ephemeral secret and configures the Realtime session", async () => {
    const request = vi.fn<typeof fetch>().mockResolvedValue(
      Response.json({
        value: "temporary-secret",
        expires_at: 12345,
        session: { id: "internal" },
      }),
    );
    const response = await setup(
      { VOICE_PROVIDER: "openai", OPENAI_API_KEY: "server-key" },
      request,
    );
    expect(response.statusCode).toBe(200);
    expect(response.json()).toMatchObject({
      provider: "openai",
      value: "temporary-secret",
      expires_at: 12345,
      dynamicVariables: { user_name: "Lena" },
    });
    expect(response.body).not.toContain("server-key");
    expect(response.body).not.toContain("internal");
    const [url, options] = request.mock.calls[0] ?? [];
    expect(url).toBe("https://api.openai.com/v1/realtime/client_secrets");
    expect(JSON.parse(String(options?.body))).toMatchObject({
      session: {
        type: "realtime",
        model: "gpt-realtime-2.1",
        instructions: expect.stringContaining("name Lena"),
      },
    });
  });
});
