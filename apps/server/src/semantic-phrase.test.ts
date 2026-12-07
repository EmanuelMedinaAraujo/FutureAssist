import { describe, expect, it, vi } from "vitest";
import {
  createGeminiEndClassifier,
  createOfferClassifier,
} from "./semantic-phrase.js";

function reply(label: string) {
  return vi.fn<typeof fetch>(async () =>
    Response.json({
      candidates: [{ content: { parts: [{ text: JSON.stringify(label) }] } }],
    }),
  );
}

describe("call endings in other words", () => {
  it.each([
    ["arrived", "safe_arrival", true],
    ["arrived", "user_request", true],
    ["goodbye", "user_request", true],
    ["goodbye", "safe_arrival", false],
    ["neither", "user_request", false],
  ] as const)(
    "reads %s as an ending for %s: %s",
    async (label, reason, ends) => {
      const request = reply(label);
      const classify = createGeminiEndClassifier("key", request);
      expect(
        await classify(
          "Thanks Mara, I'm in. Night!",
          reason,
          AbortSignal.timeout(1000),
        ),
      ).toBe(ends);
      const body = JSON.parse(String(request.mock.calls[0]?.[1]?.body));
      expect(body.contents[0].parts[0].text).toContain("I'm in");
      expect(body.generationConfig.responseJsonSchema.enum).toEqual([
        "arrived",
        "goodbye",
        "neither",
      ]);
    },
  );

  it("keeps the call open when the check fails", async () => {
    const classify = createGeminiEndClassifier(
      "key",
      vi.fn<typeof fetch>(async () => new Response("", { status: 500 })),
    );
    expect(
      await classify(
        "I'm at the lift",
        "safe_arrival",
        AbortSignal.timeout(1000),
      ),
    ).toBe(false);
  });
});

describe("spoken phone offers", () => {
  const credentials = { openAi: { key: "test" }, geminiKey: "test" };

  it("keeps an unclear semantic result without asking another model", async () => {
    const request = vi.fn<typeof fetch>().mockResolvedValue(
      Response.json({
        status: "completed",
        output: [
          {
            type: "message",
            content: [{ type: "output_text", text: '{"intent":"unclear"}' }],
          },
        ],
      }),
    );
    const classify = createOfferClassifier(credentials, request);
    expect(await classify("She said yes.", new AbortController().signal)).toBe(
      "unclear",
    );
    expect(request).toHaveBeenCalledOnce();
  });

  it("tries Gemini if the primary semantic classifier is rate-limited", async () => {
    const request = reply("accept").mockResolvedValueOnce(
      new Response(null, { status: 429 }),
    );
    const classify = createOfferClassifier(credentials, request);
    expect(
      await classify(
        "A friendly voice would make the walk easier.",
        new AbortController().signal,
      ),
    ).toBe("accept");
    expect(request.mock.calls[0]?.[0]).toBe(
      "https://api.openai.com/v1/responses",
    );
    expect(request.mock.calls[1]?.[0]).toContain(
      "generativelanguage.googleapis.com",
    );
  });
});
