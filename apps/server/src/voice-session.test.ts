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
) {
  const app = Fastify();
  apps.push(app);
  registerVoiceSession(app, parseConfig(env), readiness, request);
  return app.inject({ method: "POST", url: "/api/voice/session" });
}

afterEach(async () => {
  await Promise.all(apps.splice(0).map((app) => app.close()));
});

describe("voice session endpoint", () => {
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
