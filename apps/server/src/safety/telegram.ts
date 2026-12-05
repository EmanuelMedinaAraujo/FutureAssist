import { randomUUID } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";
import type { WalkLocation } from "@night-companion/shared";
import { z } from "zod";
import type { MakeBriefing } from "./briefing.js";
import type { EscalationChannel } from "./types.js";

const DEMO_LATITUDE = 48.2627;
const DEMO_LONGITUDE = 11.6686;
const LIVE_PERIOD_SECONDS = 60;
const LOCATION_EDIT_MS = 3000;
const chat = z.object({ id: z.number(), type: z.string() });
const sentMessage = z.object({ message_id: z.number() });
const updates = z.array(
  z.object({
    update_id: z.number(),
    message: z.object({ chat, text: z.string().optional() }).optional(),
    callback_query: z
      .object({
        id: z.string(),
        data: z.string().optional(),
        message: z.object({ chat }).optional(),
      })
      .optional(),
  }),
);
const envelope = z.object({ ok: z.literal(true), result: z.unknown() });

export function demoCoordinates({ x, z }: WalkLocation) {
  return {
    latitude: DEMO_LATITUDE - z / 111_320,
    longitude:
      DEMO_LONGITUDE +
      x / (111_320 * Math.cos((DEMO_LATITUDE * Math.PI) / 180)),
  };
}

export function createTelegramChannel({
  token,
  linkContact,
  makeBriefing,
  request = fetch,
  warn = console.warn,
}: {
  token: string;
  linkContact: (code: string, chatId: string) => boolean;
  makeBriefing?: MakeBriefing;
  request?: typeof fetch;
  warn?: (message: string) => void;
}) {
  const polling = new AbortController();
  const callbacks = new Map<string, { chatId: string; ack: () => void }>();
  const pending = new Set<Promise<unknown>>();
  let pollTask: Promise<void> | undefined;
  let offset = 0;

  async function api(method: string, body: object, signal?: AbortSignal) {
    const timeout = AbortSignal.timeout(
      method === "getUpdates" ? 33_000 : 7000,
    );
    const form = body instanceof FormData;
    const response = await request(
      `https://api.telegram.org/bot${token}/${method}`,
      {
        method: "POST",
        body: form ? body : JSON.stringify(body),
        headers: form ? undefined : { "Content-Type": "application/json" },
        redirect: "error",
        signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
      },
    );
    if (!response.ok) {
      await response.body?.cancel();
      throw new Error(`Bot API HTTP ${response.status}`);
    }
    return envelope.parse(await response.json()).result;
  }

  function run<T>(method: string, fn: () => Promise<T>) {
    const task = fn()
      .catch(() => {
        warn(`Telegram ${method} failed.`);
      })
      .finally(() => pending.delete(task));
    pending.add(task);
    return task;
  }

  async function handle(update: z.infer<typeof updates>[number]) {
    const callback = update.callback_query;
    if (callback) {
      const action = callback.data ? callbacks.get(callback.data) : undefined;
      const accepted =
        action &&
        callback.message?.chat.type === "private" &&
        action.chatId === String(callback.message.chat.id);
      if (accepted) action.ack();
      await run("answerCallbackQuery", () =>
        api("answerCallbackQuery", {
          callback_query_id: callback.id,
          text: accepted
            ? "Acknowledged. Thank you."
            : "This alert is no longer active.",
        }),
      );
    }
    const message = update.message;
    const command = /^\/start(?:@\w+)?(?:\s+([\w-]{12}))?$/u.exec(
      message?.text?.trim() ?? "",
    );
    if (message?.chat.type === "private" && command) {
      const chatId = String(message.chat.id);
      const linked = command[1] && linkContact(command[1], chatId);
      await run("sendMessage", () =>
        api("sendMessage", {
          chat_id: chatId,
          text: linked
            ? "This chat is linked to Night Companion. Walk alerts will arrive here."
            : "Open Night Companion settings for a fresh contact link code. Then send /start followed by that code in this chat.",
        }),
      );
    }
  }

  async function poll() {
    while (!polling.signal.aborted) {
      try {
        const result = await api(
          "getUpdates",
          {
            offset,
            timeout: 25,
            allowed_updates: ["message", "callback_query"],
          },
          polling.signal,
        );
        for (const update of updates.parse(result)) {
          await handle(update);
          offset = update.update_id + 1;
        }
      } catch {
        if (!polling.signal.aborted) {
          warn("Telegram polling failed. Retrying in 3 seconds.");
          await sleep(3000, undefined, { signal: polling.signal }).catch(
            () => undefined,
          );
        }
      }
    }
  }

  const channel: EscalationChannel = {
    name: "telegram",
    alert(contact, incident, respond) {
      if (!contact.telegramChatId) return;
      const chatId = contact.telegramChatId;
      const data = `nc:${randomUUID()}`;
      const briefingController = new AbortController();
      let active = true;
      let messageId: number | undefined;
      let locationId: number | undefined;
      let latest = incident.location;
      let sentLocation: WalkLocation | undefined;
      let busy = false;
      let nextEditAt = 0;
      let editTimer: ReturnType<typeof setTimeout> | undefined;
      const chatFields = { chat_id: chatId };
      const lastKnown = incident.location?.label;
      const text = `${incident.userName}'s walk needs attention. Please check in with ${incident.userName}. ${lastKnown ? `Last known: ${lastKnown}. The map pin shows the demo location.` : "There is no location update yet."}`;

      function removeButton(id: number) {
        return run("editMessageReplyMarkup", () =>
          api("editMessageReplyMarkup", {
            ...chatFields,
            message_id: id,
            reply_markup: { inline_keyboard: [] },
          }),
        );
      }

      function stopLocation(id: number) {
        return run("stopMessageLiveLocation", () =>
          api("stopMessageLiveLocation", { ...chatFields, message_id: id }),
        );
      }

      function publishLocation() {
        const location = latest;
        if (
          !active ||
          busy ||
          !messageId ||
          !location ||
          (location.x === sentLocation?.x && location.z === sentLocation.z)
        )
          return;
        clearTimeout(editTimer);
        const delay = nextEditAt - Date.now();
        if (delay > 0) {
          editTimer = setTimeout(publishLocation, delay);
          editTimer.unref();
          return;
        }
        busy = true;
        const fields = { ...chatFields, ...demoCoordinates(location) };
        const method =
          locationId === undefined ? "sendLocation" : "editMessageLiveLocation";
        void run(method, async () => {
          if (locationId === undefined) {
            const result = await api(method, {
              ...fields,
              live_period: LIVE_PERIOD_SECONDS,
            });
            const id = sentMessage.parse(result).message_id;
            if (active) locationId = id;
            else await stopLocation(id);
          } else {
            await api(method, { ...fields, message_id: locationId });
          }
        }).finally(() => {
          sentLocation = location;
          nextEditAt =
            Date.now() + (method === "sendLocation" ? 0 : LOCATION_EDIT_MS);
          busy = false;
          publishLocation();
        });
      }

      callbacks.set(data, { chatId, ack: () => respond("acknowledged") });
      void run("sendMessage", async () => {
        const result = await api("sendMessage", {
          ...chatFields,
          text,
          reply_markup: {
            inline_keyboard: [[{ text: "I'm on it", callback_data: data }]],
          },
        });
        messageId = sentMessage.parse(result).message_id;
        if (!active) {
          await removeButton(messageId);
          return;
        }
        publishLocation();
        if (!makeBriefing) {
          warn(
            "Telegram voice briefing skipped because Gemini TTS is unavailable.",
          );
          return;
        }
        void run("voice briefing", async () => {
          try {
            const { blob, fileName } = await makeBriefing(
              text,
              briefingController.signal,
            );
            if (!active) return;
            const form = new FormData();
            form.set("chat_id", chatId);
            const opus = fileName.endsWith(".ogg");
            form.set(opus ? "voice" : "document", blob, fileName);
            if (!opus) form.set("caption", "Voice briefing (WAV)");
            await api(
              opus ? "sendVoice" : "sendDocument",
              form,
              briefingController.signal,
            );
          } catch (error) {
            if (active) throw error;
          }
        });
      });
      return {
        cancel() {
          active = false;
          briefingController.abort();
          clearTimeout(editTimer);
          callbacks.delete(data);
          if (messageId) void removeButton(messageId);
          if (locationId) void stopLocation(locationId);
        },
        locationUpdate(location) {
          latest = location;
          publishLocation();
        },
      };
    },
  };

  return {
    channel,
    start() {
      pollTask ??= poll();
    },
    async stop() {
      polling.abort();
      await pollTask;
      while (pending.size) await Promise.all(pending);
    },
  };
}
