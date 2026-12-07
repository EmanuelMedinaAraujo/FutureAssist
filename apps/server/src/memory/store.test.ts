import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import Fastify from "fastify";
import { expect, it, vi } from "vitest";
import { parseConfig } from "../config.js";
import { registerSafety } from "../safety/runtime.js";
import { createVoiceMatcher } from "../transcript-matcher.js";
import { registerSettings } from "./settings.js";
import { createMemoryStore } from "./store.js";
import { createGeminiSummarizer, createSessionMemories } from "./summary.js";

it("persists settings, contacts, opt-in and memory deletion across store instances", () => {
  const dir = mkdtempSync(join(tmpdir(), "night-companion-store-"));
  const path = join(dir, "night-companion.db");
  let store = createMemoryStore(path);
  try {
    expect(store.dynamicVariables()).toMatchObject({
      user_name: "Lena",
      contacts: "Anna, Mom",
      memories: expect.stringContaining("cookie bake-off"),
    });
    const anna = store.getContacts()[0];
    if (!anna) throw new Error("Missing Anna");
    const sam = store.addContact({
      firstName: "Sam",
      relation: "Friend",
      enabled: true,
    });
    expect(store.reorderContacts([sam, sam, sam])).toBe(false);
    expect(
      store.reorderContacts([
        sam,
        ...store
          .getContacts()
          .filter(({ id }) => id !== sam)
          .map(({ id }) => id),
      ]),
    ).toBe(true);
    store.updateContact(anna.id, {
      firstName: "Anna",
      relation: "Sister",
      enabled: false,
    });
    const link = store.makeLinkCode(sam, 1000);
    if (!link) throw new Error("Missing link");
    expect(store.linkTelegram(link.code, "1234", link.expiresAt)).toBe(false);
    expect(store.linkTelegram(link.code, "1234", 1001)).toBe(true);
    store.updateProfile({ name: "Rosa", optIn: false });
    store.updatePhrases({
      deterrent: "Bring an umbrella",
      alertFriends: "I fancy custard",
      end: "I made it to the stairs",
    });
    const memory = store.getMemories()[0];
    if (!memory) throw new Error("Missing memory");
    expect(store.deleteMemory(memory.id)).toBe(true);
    store.close();

    store = createMemoryStore(path);
    expect(store.getMemories()).toHaveLength(3);
    expect(store.getPublicContacts()[0]).toMatchObject({
      firstName: "Sam",
      priority: 1,
      telegramLinked: true,
    });
    expect(store.dynamicVariables()).toMatchObject({
      user_name: "Rosa",
      contacts: "Sam, Mom",
      memories: "",
      end_phrase_hint: "I made it to the stairs",
    });
    expect(store.unlinkTelegram(sam)).toBe(true);
    expect(store.deleteContact(sam)).toBe(true);
  } finally {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

it("uses current vehicle rules with an older profile and preserves its custom code phrases", () => {
  const dir = mkdtempSync(join(tmpdir(), "night-companion-legacy-store-"));
  const path = join(dir, "night-companion.db");
  let store = createMemoryStore(path);
  try {
    store.updatePhrases({
      deterrent: "Bring an umbrella",
      alertFriends: "I fancy custard",
      end: "I made it to the stairs",
    });
    const headlightsOn = store
      .getRules()
      .find(({ id }) => id === "headlights-on");
    if (!headlightsOn) throw new Error("Missing bundled headlights-on rule");
    store.close();
    const legacy = new DatabaseSync(path);
    try {
      legacy
        .prepare("INSERT INTO phrases (kind, phrase, rule) VALUES (?, ?, ?)")
        .run(
          "headlights-on",
          "headlights on",
          JSON.stringify({ ...headlightsOn, phrases: ["headlights on"] }),
        );
    } finally {
      legacy.close();
    }
    store = createMemoryStore(path);
    const { match } = createVoiceMatcher(store.getRules());
    expect(
      match("Could you turn the headlights on? It's a bit dark here."),
    ).toMatchObject([{ rule: { id: "headlights-on" } }]);
    expect(match("Could you switch them off? I've parked now.")).toMatchObject([
      { rule: { id: "headlights-off" } },
    ]);
    expect(match("I fancy custard")).toMatchObject([{ rule: { id: "tea" } }]);
    expect(match("I'd love a cup of tea")).toEqual([]);
  } finally {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

it("validates REST settings and reloads the running matcher's rules after an edit", async () => {
  const app = Fastify();
  const runtime = registerSafety(app, parseConfig({}), { dbPath: ":memory:" });
  try {
    expect(runtime.matchTranscript("I'd love a cup of tea")[0]?.rule.kind).toBe(
      "alert_friends",
    );
    const get = await app.inject({ url: "/api/settings" });
    expect(get.statusCode).toBe(200);
    expect(get.json().telegramEnabled).toBe(false);
    expect(get.json().contacts[0]).not.toHaveProperty("telegramChatId");

    const put = (payload: object) =>
      app.inject({ method: "PUT", url: "/api/settings/phrases", payload });
    expect(
      (
        await put({
          deterrent: "Same phrase",
          alertFriends: "Same phrase",
          end: "Done walking",
        })
      ).statusCode,
    ).toBe(400);
    expect(
      (
        await put({
          deterrent: "Bring an umbrella",
          alertFriends: "I fancy custard",
          end: "I made it to the stairs",
        })
      ).statusCode,
    ).toBe(200);
    expect(runtime.matchTranscript("I'd love a cup of tea")).toEqual([]);
    expect(runtime.matchTranscript("I fancy custard")[0]?.rule.kind).toBe(
      "alert_friends",
    );
    expect(
      runtime.matchTranscript("Mara please flash my lights")[0]?.rule.kind,
    ).toBe("vehicle");
  } finally {
    await app.close();
  }
});

it("generates one opted-in summary from ordinary user turns and rejects unsafe output", async () => {
  const store = createMemoryStore(":memory:");
  const model = vi.fn<typeof fetch>(async () =>
    Response.json({
      candidates: [
        {
          content: {
            parts: [
              {
                text: JSON.stringify([
                  "Enjoys the cello.",
                  "I'd love a cup of tea",
                  "Had a police alert.",
                ]),
              },
            ],
          },
        },
      ],
    }),
  );
  const summaries = createSessionMemories(
    store,
    createGeminiSummarizer("mock-key", model),
  );
  const sample = [
    "I played cello at a concert today.",
    "I'd love a cup of tea",
    "Please call the police",
    "I'm at the elevator, thanks!",
  ];
  function record(id: string) {
    store.startSession(id);
    summaries.start(id);
    sample.forEach((text, i) => {
      summaries.transcript(id, {
        type: "voice.transcript",
        role: "user",
        source: "microphone",
        final: true,
        turnId: String(i),
        text,
      });
    });
    summaries.transcript(id, {
      type: "voice.transcript",
      role: "agent",
      turnId: "model",
      text: "You love tennis.",
    });
    store.finishSession(id, "safe_arrival");
    summaries.finish(id);
    summaries.finish(id);
  }

  try {
    record("walk");
    await vi.waitFor(() =>
      expect(store.getSessions()[0]?.summary).toEqual(["Enjoys the cello."]),
    );
    expect(store.getSessions()[0]?.outcome).toBe("safe_arrival");
    expect(
      store
        .getMemories()
        .filter(({ source }) => source === "session")
        .map(({ text }) => text),
    ).toEqual(["Enjoys the cello."]);
    const body = JSON.parse(String(model.mock.calls[0]?.[1]?.body));
    expect(JSON.parse(body.contents[0].parts[0].text)).toEqual([sample[0]]);
    expect(body.generationConfig).toMatchObject({
      responseMimeType: "application/json",
      responseJsonSchema: { type: "array", items: { type: "string" } },
      thinkingConfig: { thinkingLevel: "LOW" },
    });

    store.updateProfile({ name: "Lena", optIn: false });
    record("opted-out");
    expect(model).toHaveBeenCalledOnce();
    const saved = store
      .getMemories()
      .find(({ source }) => source === "session");
    if (!saved) throw new Error("Missing session memory");
    expect(store.deleteMemory(saved.id)).toBe(true);
    expect(
      store.getSessions().find(({ id }) => id === "walk")?.summary,
    ).toEqual([]);
  } finally {
    await summaries.stop();
    store.close();
  }
});

it("keeps the recorded session outcome when summarization fails", async () => {
  const store = createMemoryStore(":memory:");
  const warn = vi.fn();
  const summaries = createSessionMemories(
    store,
    () => {
      throw new Error("Gemini failed");
    },
    warn,
  );
  try {
    store.startSession("walk");
    summaries.start("walk");
    summaries.transcript("walk", {
      type: "voice.transcript",
      role: "user",
      source: "microphone",
      final: true,
      turnId: "1",
      text: "I like playing the cello.",
    });
    store.finishSession("walk", "user_request");
    expect(() => summaries.finish("walk")).not.toThrow();
    await vi.waitFor(() => expect(warn).toHaveBeenCalledOnce());
    expect(store.getSessions()[0]).toMatchObject({
      outcome: "user_request",
      summary: [],
    });
  } finally {
    await summaries.stop();
    store.close();
  }
});

it("issues expiring link codes without disclosing chat IDs over REST", async () => {
  const app = Fastify();
  const store = createMemoryStore(":memory:");
  registerSettings(app, store, true);
  try {
    const id = store.getContacts()[0]?.id;
    const link = await app.inject({
      method: "POST",
      url: `/api/settings/contacts/${id}/link`,
    });
    expect(link.statusCode).toBe(200);
    expect(store.linkTelegram(link.json().code, "123")).toBe(true);
    const get = (await app.inject({ url: "/api/settings" })).json();
    expect(get.contacts[0]).toMatchObject({ telegramLinked: true });
    expect(get.contacts[0]).not.toHaveProperty("telegramChatId");
    expect(get.contacts[0]).not.toHaveProperty("linkCode");
  } finally {
    await app.close();
    store.close();
  }
});
