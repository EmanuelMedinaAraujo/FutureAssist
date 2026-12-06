import { describe, expect, it, vi } from "vitest";
import { createGeminiEndClassifier } from "./semantic-phrase.js";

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
