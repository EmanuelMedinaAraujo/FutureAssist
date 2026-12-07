import { describe, expect, it, vi } from "vitest";
import { elevenLabsRequest, provisionAgent } from "./elevenlabs.js";

const sarah = { voice_id: "EXAVITQu4vr4xnSDxMaL", name: "Sarah" };
const custom = { voice_id: "custom-voice", name: "Other voice" };

function workspaceMock(existing = false) {
  const agentId = "demo-agent";
  const spikeAgents = [
    { name: "night-companion-spike", agent_id: "spike-one" },
    { name: "night-companion-spike-custom", agent_id: "spike-two" },
  ];
  const spikes = {
    id: "spike-tool",
    tool_config: {
      type: "client",
      name: "vehicle_action",
      description: "Spike tool",
    },
  };
  const names = [
    "nc_vehicle_action",
    "end_companion_call",
    "show_camera",
    "get_surroundings",
    "contact_friend",
  ];
  const managed = names.map((name) => ({
    id: `managed-${name}`,
    tool_config: {
      type: "client",
      name,
      description: "Night Companion demo. Existing description",
    },
  }));
  const request = vi.fn<typeof fetch>(async (input, init) => {
    const url = new URL(String(input));
    const method = init?.method;
    const path = url.pathname;
    if (method === "GET" && path === "/v1/voices")
      return Response.json({ voices: [custom, sarah] });
    if (method === "GET" && path === "/v1/convai/agents") {
      const cursor = url.searchParams.get("cursor");
      return Response.json(
        cursor
          ? {
              agents: existing
                ? [{ name: "night-companion", agent_id: agentId }]
                : [],
            }
          : { agents: spikeAgents, next_cursor: "another-page" },
      );
    }
    if (method === "GET" && path === "/v1/convai/tools") {
      return Response.json({ tools: [spikes, ...(existing ? managed : [])] });
    }
    if (
      (method === "POST" && path === "/v1/convai/tools") ||
      (method === "PATCH" && path.startsWith("/v1/convai/tools/managed-"))
    ) {
      const { tool_config } = JSON.parse(String(init?.body));
      return Response.json({ id: `managed-${tool_config.name}`, tool_config });
    }
    if (
      (method === "POST" && path === "/v1/convai/agents/create") ||
      (method === "PATCH" && path === `/v1/convai/agents/${agentId}`)
    ) {
      return Response.json({ agent_id: agentId, name: "night-companion" });
    }
    throw new Error(`Unexpected ${method} ${path}`);
  });
  const calls = () =>
    request.mock.calls.map(([url, init]) => ({
      path: new URL(String(url)).pathname,
      method: init?.method,
      body: init?.body ? JSON.parse(String(init.body)) : undefined,
    }));
  return { request, calls };
}

describe("ElevenLabs provisioning", () => {
  it("creates the exact agent and uses a prefix only for a conflicting tool", async () => {
    const { request, calls } = workspaceMock();
    const provisioned = await provisionAgent(
      elevenLabsRequest("test-key", request),
    );
    expect(provisioned).toEqual({
      agentId: "demo-agent",
      voiceId: sarah.voice_id,
      toolNames: { vehicle_action: "nc_vehicle_action" },
    });
    expect(
      calls()
        .filter(({ method }) => method === "POST")
        .slice(0, 5)
        .map(({ body }) => body.tool_config.name),
    ).toEqual([
      "nc_vehicle_action",
      "end_companion_call",
      "show_camera",
      "get_surroundings",
      "contact_friend",
    ]);
    expect(calls().at(-1)).toMatchObject({
      path: "/v1/convai/agents/create",
      method: "POST",
      body: {
        name: "night-companion",
        conversation_config: {
          realtime_model: "eleven_realtime_v1_max",
          conversation: { max_duration_seconds: expect.any(Number) },
          tts: { voice_id: sarah.voice_id },
          agent: {
            language: "en",
            first_message: "",
            prompt: {
              max_tokens: 1024,
              tool_ids: expect.arrayContaining(["managed-nc_vehicle_action"]),
            },
          },
        },
        platform_settings: { auth: { enable_auth: true } },
      },
    });
    expect(
      calls().at(-1)?.body.conversation_config.conversation
        .max_duration_seconds,
    ).toBeGreaterThanOrEqual(60);
    expect(calls().some(({ method }) => method === "PATCH")).toBe(false);
  });

  it("updates the existing agent and managed tools, and applies a configured voice", async () => {
    const { request, calls } = workspaceMock(true);
    const provisioned = await provisionAgent(
      elevenLabsRequest("test-key", request),
      custom.voice_id,
      "eleven_realtime_v1_max",
    );
    expect(provisioned.voiceId).toBe(custom.voice_id);
    expect(calls().at(-1)?.body.conversation_config.realtime_model).toBe(
      "eleven_realtime_v1_max",
    );
    const updates = calls().filter(({ method }) => method === "PATCH");
    expect(updates.map(({ path }) => path)).toEqual([
      "/v1/convai/tools/managed-nc_vehicle_action",
      "/v1/convai/tools/managed-end_companion_call",
      "/v1/convai/tools/managed-show_camera",
      "/v1/convai/tools/managed-get_surroundings",
      "/v1/convai/tools/managed-contact_friend",
      "/v1/convai/agents/demo-agent",
    ]);
    expect(
      calls().some(({ method }) => method === "POST" || method === "DELETE"),
    ).toBe(false);
  });

  it("fails before writing if a configured voice is unavailable", async () => {
    const { request, calls } = workspaceMock();
    await expect(
      provisionAgent(elevenLabsRequest("test-key", request), "missing"),
    ).rejects.toThrow("ELEVENLABS_VOICE_ID");
    expect(calls().every(({ method }) => method === "GET")).toBe(true);
  });
});
