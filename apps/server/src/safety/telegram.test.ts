import { expect, it, vi } from "vitest";
import { createMemoryStore } from "../memory/store.js";
import { createSafetyService } from "./index.js";
import { createTelegramChannel, demoCoordinates } from "./telegram.js";

it("links a private chat, alerts it with voice and live location, validates callbacks and stops sharing", async () => {
  const store = createMemoryStore(":memory:");
  const contact = store.getContacts()[0];
  if (!contact) throw new Error("Missing demo contact");
  const code = store.makeLinkCode(contact.id)?.code;
  const calls: { method: string; body: Record<string, unknown> | FormData }[] =
    [];
  const queued: unknown[] = [];
  let wake: (() => void) | undefined;
  let latestId = 100;
  const request: typeof fetch = async (input, init) => {
    const method = String(input).split("/").at(-1) ?? "";
    const body =
      init?.body instanceof FormData
        ? init.body
        : JSON.parse(String(init?.body));
    calls.push({ method, body });
    if (method === "getUpdates") {
      if (!queued.length) {
        await new Promise<void>((resolve, reject) => {
          wake = resolve;
          init?.signal?.addEventListener(
            "abort",
            () => reject(new Error("Cancelled")),
            { once: true },
          );
        });
      }
      return Response.json({ ok: true, result: queued.splice(0) });
    }
    return Response.json({ ok: true, result: { message_id: latestId++ } });
  };
  function push(update: object) {
    queued.push(update);
    wake?.();
  }
  const warn = vi.fn();
  const makeBriefing = vi.fn(async () => ({
    blob: new Blob(["OggS"], { type: "audio/ogg" }),
    fileName: "briefing.ogg",
  }));
  const telegram = createTelegramChannel({
    token: "mock-token",
    linkContact: store.linkTelegram,
    request,
    warn,
    makeBriefing,
  });
  const notify = vi.fn();
  const service = createSafetyService({
    contacts: store.getContacts,
    channels: [telegram.channel],
    notify,
    warn,
  });
  const waitFor = (method: string) =>
    vi.waitFor(() => {
      const call = calls.find((entry) => entry.method === method);
      expect(call).toBeDefined();
      if (!call) throw new Error("Missing API call");
      return call.body;
    });

  telegram.start();
  try {
    push({
      update_id: 1,
      message: { chat: { id: 45, type: "private" }, text: `/start ${code}` },
    });
    await vi.waitFor(() =>
      expect(store.getContacts()[0]?.telegramChatId).toBe("45"),
    );
    expect(store.linkTelegram(code ?? "", "56")).toBe(false);

    const loc = { x: 1, z: 1, label: "Garage · 20 m from the elevator" };
    service.sessionStarted({ sessionId: "walk", userName: "Lena" });
    service.locationUpdate("walk", loc);
    service.alertFriends("walk", "code_phrase");
    const location = await waitFor("sendLocation");
    expect(location).toEqual({
      chat_id: "45",
      ...demoCoordinates(loc),
      live_period: 60,
    });
    const body = calls.find(
      ({ method, body }) =>
        method === "sendMessage" &&
        !(body instanceof FormData) &&
        body.reply_markup,
    )?.body;
    expect(body).toMatchObject({
      text: expect.stringContaining("Lena's walk needs attention"),
    });
    if (!body || body instanceof FormData) throw new Error("Missing alert");
    const { reply_markup } = body;
    const button = (
      reply_markup as {
        inline_keyboard: { text: string; callback_data: string }[][];
      }
    ).inline_keyboard[0]?.[0];
    expect(button?.text).toBe("I'm on it");

    const voice = await waitFor("sendVoice");
    expect(voice).toBeInstanceOf(FormData);
    expect(makeBriefing).toHaveBeenCalledWith(
      expect.stringContaining(loc.label),
      expect.any(AbortSignal),
    );
    const moved = { ...loc, x: 5, z: -6 };
    service.locationUpdate("walk", moved);
    expect(await waitFor("editMessageLiveLocation")).toMatchObject({
      chat_id: "45",
      ...demoCoordinates(moved),
    });

    push({
      update_id: 2,
      callback_query: {
        id: "wrong-chat",
        data: button?.callback_data,
        message: { chat: { id: 99, type: "private" } },
      },
    });
    expect(await waitFor("answerCallbackQuery")).toMatchObject({
      text: "This alert is no longer active.",
    });
    expect(notify).not.toHaveBeenCalled();

    push({
      update_id: 3,
      callback_query: {
        id: "correct-chat",
        data: button?.callback_data,
        message: { chat: { id: 45, type: "private" } },
      },
    });
    await vi.waitFor(() =>
      expect(notify).toHaveBeenCalledExactlyOnceWith("walk", {
        type: "covert",
        text: "[COVERT_ACTION contacts_alerted name=Anna status=acknowledged]",
        acknowledgement: { incidentId: expect.any(String), firstName: "Anna" },
      }),
    );
    expect(await waitFor("editMessageReplyMarkup")).toMatchObject({
      reply_markup: { inline_keyboard: [] },
    });
    expect(await waitFor("stopMessageLiveLocation")).toMatchObject({
      chat_id: "45",
    });
    expect(warn).not.toHaveBeenCalled();
  } finally {
    service.stop();
    await telegram.stop();
    store.close();
  }
});
