import { afterEach, describe, expect, it, vi } from "vitest";
import { parseConfig } from "./config.js";
import { createPreflight } from "./preflight.js";

const elevenLabsConfig = parseConfig({
  VOICE_PROVIDER: "elevenlabs",
  ELEVENLABS_API_KEY: "sample-elevenlabs-key",
});

afterEach(() => vi.useRealTimers());

describe("preflight", () => {
  it("shows setup instructions without making requests when the key is missing", async () => {
    const request = vi.fn<typeof fetch>();
    const result = await createPreflight(
      parseConfig({ VOICE_PROVIDER: "elevenlabs" }),
      request,
    )();
    expect(result.checks).toMatchObject([
      { id: "server", status: "ok" },
      {
        id: "voice-key",
        status: "error",
        hint: expect.stringContaining("ELEVENLABS_API_KEY"),
      },
      { id: "assistant-agent", status: "error" },
    ]);
    expect(request).not.toHaveBeenCalled();
  });

  it("validates ElevenLabs using Agents access and keeps the key out of the result", async () => {
    const request = vi.fn<typeof fetch>().mockResolvedValue(new Response("[]"));
    const result = await createPreflight(elevenLabsConfig, request)();
    expect(result.checks[1]).toMatchObject({ status: "ok" });
    expect(request).toHaveBeenCalledWith(
      "https://api.elevenlabs.io/v1/convai/agents?page_size=1",
      expect.objectContaining({ method: "GET", redirect: "error" }),
    );
    expect(
      new Headers(request.mock.calls[0]?.[1]?.headers).get("xi-api-key"),
    ).toBe("sample-elevenlabs-key");
    expect(JSON.stringify(result)).not.toContain("sample-elevenlabs-key");
  });

  it.each([
    [401, "error", "rejected the key"],
    [403, "error", "Agents access"],
    [429, "warn", "HTTP 429"],
    [502, "warn", "HTTP 502"],
  ])("gives an actionable hint for HTTP %i", async (status, expected, hint) => {
    const request = vi
      .fn<typeof fetch>()
      .mockResolvedValue(new Response("Private upstream details", { status }));
    const result = await createPreflight(elevenLabsConfig, request)();
    expect(result.checks[1]).toMatchObject({
      status: expected,
      hint: expect.stringContaining(hint),
    });
    expect(JSON.stringify(result)).not.toContain("Private upstream details");
  });

  it("reports a connection failure without forwarding the exception", async () => {
    const request = vi
      .fn<typeof fetch>()
      .mockRejectedValue(new Error("Private upstream details"));
    const result = await createPreflight(elevenLabsConfig, request)();
    expect(result.checks[1]).toMatchObject({
      status: "warn",
      hint: expect.stringContaining("internet connection"),
    });
    expect(JSON.stringify(result)).not.toContain("Private upstream details");
  });

  it("coalesces concurrent requests and reruns the check after 60 seconds", async () => {
    vi.useFakeTimers();
    const request = vi
      .fn<typeof fetch>()
      .mockImplementation(async () => new Response(null));
    const preflight = createPreflight(elevenLabsConfig, request);
    await Promise.all([preflight(), preflight()]);
    vi.advanceTimersByTime(59_999);
    await preflight();
    expect(request).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(1);
    await preflight();
    expect(request).toHaveBeenCalledTimes(2);
  });

  it("reports the provisioned agent as ready", async () => {
    const request = vi.fn<typeof fetch>().mockResolvedValue(new Response(null));
    const ready = createPreflight(elevenLabsConfig, request, () => ({
      id: "assistant-agent",
      status: "ok",
      hint: "Mara is ready.",
    }));
    expect((await ready()).checks[2]).toMatchObject({ status: "ok" });
  });

  it("uses the OpenAI key when that provider is selected", async () => {
    const config = parseConfig({
      VOICE_PROVIDER: "openai",
      OPENAI_API_KEY: "sample-openai-key",
    });
    const request = vi.fn<typeof fetch>().mockResolvedValue(new Response(null));
    const result = await createPreflight(config, request)();
    expect(result.checks[1]).toMatchObject({ status: "ok" });
    expect(request.mock.calls[0]?.[0]).toBe("https://api.openai.com/v1/models");
    expect(
      new Headers(request.mock.calls[0]?.[1]?.headers).get("authorization"),
    ).toBe("Bearer sample-openai-key");
  });

  it("validates the Gemini key and configured model", async () => {
    const config = parseConfig({
      VOICE_PROVIDER: "gemini",
      GEMINI_API_KEY: "sample-gemini-key",
      GEMINI_LIVE_MODEL: "test-live-model",
    });
    const request = vi.fn<typeof fetch>().mockResolvedValue(new Response(null));
    const result = await createPreflight(config, request)();
    expect(result.checks[1]).toMatchObject({ status: "ok" });
    expect(result.checks[2]).toMatchObject({
      status: "ok",
      hint: expect.stringContaining("test-live-model"),
    });
    const [url, options] = request.mock.calls[0] ?? [];
    expect(url).toBe(
      "https://generativelanguage.googleapis.com/v1beta/models/test-live-model",
    );
    expect(new Headers(options?.headers).get("x-goog-api-key")).toBe(
      "sample-gemini-key",
    );
    expect(JSON.stringify(result)).not.toContain("sample-gemini-key");
  });

  it("treats Gemini's HTTP 400 as a rejected key", async () => {
    const config = parseConfig({
      VOICE_PROVIDER: "gemini",
      GEMINI_API_KEY: "invalid",
    });
    const request = vi
      .fn<typeof fetch>()
      .mockResolvedValue(new Response(null, { status: 400 }));
    const result = await createPreflight(config, request)();
    expect(result.checks[1]).toMatchObject({
      status: "error",
      hint: expect.stringContaining("GEMINI_API_KEY"),
    });
  });
});
