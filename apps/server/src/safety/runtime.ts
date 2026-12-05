import type {
  EscalationServerMessage,
  ServerConfig,
  VoiceTranscriptMessage,
} from "@night-companion/shared";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { registerSettings } from "../memory/settings.js";
import { createMemoryStore } from "../memory/store.js";
import {
  createGeminiSummarizer,
  createSessionMemories,
} from "../memory/summary.js";
import { createTranscriptMatcher } from "../transcript-matcher.js";
import { createGeminiBriefing } from "./briefing.js";
import { createSafetyService } from "./index.js";
import { createSimulatedChannel } from "./simulated.js";
import { createTelegramChannel } from "./telegram.js";
import type { SafetyHooks } from "./types.js";

export function registerSafety(
  app: FastifyInstance,
  config: ServerConfig,
  {
    dbPath,
    onSettled,
  }: { dbPath?: string; onSettled?: (id: string) => void } = {},
) {
  const store = createMemoryStore(dbPath);
  const summaries = createSessionMemories(
    store,
    config.geminiApiKey
      ? createGeminiSummarizer(config.geminiApiKey)
      : undefined,
  );
  const clients = new Map<string, (message: EscalationServerMessage) => void>();
  const pending = new Map<string, Map<string, EscalationServerMessage>>();
  const expired = new Map<string, ReturnType<typeof setTimeout>>();
  const finished = new Set<string>();

  function publish(id: string, key: string, message: EscalationServerMessage) {
    const client = clients.get(id);
    if (client) {
      client(message);
      return;
    }
    let queue = pending.get(id);
    if (!queue) {
      queue = new Map();
      pending.set(id, queue);
    }
    queue.set(key, message);
  }

  const simulated = createSimulatedChannel((id, alert) => {
    publish(id, alert.contactId, { type: "escalation.phone", alert });
  });
  const telegram = config.telegramBotToken
    ? createTelegramChannel({
        token: config.telegramBotToken,
        linkContact: store.linkTelegram,
        makeBriefing: config.geminiApiKey
          ? createGeminiBriefing(config.geminiApiKey)
          : undefined,
      })
    : undefined;

  const service = createSafetyService({
    contacts: store.getContacts,
    channels: telegram
      ? [simulated.channel, telegram.channel]
      : [simulated.channel],
    notify(id, notice) {
      publish(id, "notice", { type: "escalation.notice", notice });
    },
    record(incident) {
      store.recordIncident(incident);
      if (
        incident.status !== "acknowledged" &&
        incident.status !== "unanswered"
      )
        return;
      const id = incident.sessionId;
      finished.add(id);
      store.finishSession(
        id,
        incident.status === "acknowledged"
          ? "contact_acknowledged"
          : "unanswered",
      );
      summaries.finish(id);
      // Retain a disconnected dashboard's last escalation snapshot briefly.
      if (!clients.has(id)) retireLater(id);
      onSettled?.(id);
    },
  });
  const hooks: SafetyHooks = {
    ...service,
    sessionStarted(session) {
      service.sessionStarted(session);
      store.startSession(session.sessionId);
      summaries.start(session.sessionId);
    },
    sessionEnded(id, reason) {
      service.sessionEnded(id, reason);
      store.finishSession(id, reason);
      summaries.finish(id);
      discard(id);
    },
  };

  function discard(id: string) {
    clients.delete(id);
    pending.delete(id);
    finished.delete(id);
    clearTimeout(expired.get(id));
    expired.delete(id);
  }

  function retireLater(id: string) {
    clearTimeout(expired.get(id));
    const timer = setTimeout(() => {
      service.forget(id);
      discard(id);
    }, 60_000);
    timer.unref();
    expired.set(id, timer);
  }

  let revision = -1;
  let match = createTranscriptMatcher([]);
  registerSettings(app, store, Boolean(telegram));
  app.addHook("onListen", () => telegram?.start());
  app.addHook("onClose", async () => {
    service.stop();
    for (const id of expired.keys()) discard(id);
    await Promise.all([summaries.stop(), telegram?.stop()]);
    store.close();
  });

  return {
    hooks,
    profile: store.getProfile,
    dynamicVariables: store.dynamicVariables,
    hasContact: (firstName: string) =>
      store.getContacts().some((c) => c.enabled && c.firstName === firstName),
    matchTranscript(text: string) {
      if (revision !== store.getRuleRevision()) {
        revision = store.getRuleRevision();
        match = createTranscriptMatcher(store.getRules());
      }
      return match(text);
    },
    transcript: (id: string, message: VoiceTranscriptMessage) =>
      summaries.transcript(id, message),
    respond: simulated.respond,
    bind(id: string, send: (message: EscalationServerMessage) => void) {
      clients.set(id, send);
      clearTimeout(expired.get(id));
      expired.delete(id);
      for (const message of pending.get(id)?.values() ?? []) send(message);
      pending.delete(id);
      return () => {
        if (clients.get(id) !== send) return;
        clients.delete(id);
        if (finished.has(id)) retireLater(id);
      };
    },
  };
}

export type SafetyRuntime = ReturnType<typeof registerSafety>;

export const escalationInput = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("escalation.response"),
    id: z.uuid(),
    response: z.enum(["acknowledged", "declined"]),
  }),
  z.object({
    type: z.literal("escalation.request"),
    firstName: z.string().min(1).max(40),
  }),
  z.object({
    type: z.literal("escalation.location"),
    x: z.number().min(-150).max(150),
    z: z.number().min(-150).max(150),
    label: z.string().min(1).max(100),
  }),
]);
export type EscalationInput = z.infer<typeof escalationInput>;
