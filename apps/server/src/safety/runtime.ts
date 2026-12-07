import type {
  EscalationIncident,
  EscalationServerMessage,
  SafetyHooks,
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
import { openAiCredentials } from "../openai-headers.js";
import {
  createGeminiEndClassifier,
  createGeminiPhraseClassifier,
  createOfferClassifier,
} from "../semantic-phrase.js";
import {
  createVoiceMatcher,
  type TranscriptMatch,
} from "../transcript-matcher.js";
import { createGeminiBriefing } from "./briefing.js";
import { createSafetyService } from "./index.js";
import { createSimulatedChannel } from "./simulated.js";
import { createTelegramChannel } from "./telegram.js";

export function registerSafety(
  app: FastifyInstance,
  config: ServerConfig,
  {
    dbPath,
    onIncident,
  }: {
    dbPath?: string;
    onIncident?: (incident: EscalationIncident) => void;
  } = {},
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
      onIncident?.(incident);
    },
  });
  const hooks: SafetyHooks = {
    ...service,
    sessionStarted(session) {
      service.sessionStarted(session);
      store.startSession(session.sessionId);
      if (!session.simulatedOnly) summaries.start(session.sessionId);
    },
    sessionEnded(id, reason) {
      service.sessionEnded(id, reason);
      store.finishSession(id, reason);
      summaries.finish(id);
    },
  };

  let revision = -1;
  const classify = config.geminiApiKey
    ? createGeminiPhraseClassifier(config.geminiApiKey)
    : undefined;
  let matcher = createVoiceMatcher([], classify);
  function getMatcher() {
    if (revision !== store.getRuleRevision()) {
      revision = store.getRuleRevision();
      matcher = createVoiceMatcher(store.getRules(), classify);
    }
    return matcher;
  }
  registerSettings(app, store, Boolean(telegram));
  app.addHook("onListen", () => telegram?.start());
  app.addHook("onClose", async () => {
    service.stop();
    await Promise.all([summaries.stop(), telegram?.stop()]);
    store.close();
  });

  return {
    hooks,
    profile: store.getProfile,
    classifyEnd: config.geminiApiKey
      ? createGeminiEndClassifier(config.geminiApiKey)
      : undefined,
    classifyOffer: createOfferClassifier({
      openAi: config.openAiApiKey
        ? openAiCredentials(config.openAiApiKey, config)
        : undefined,
      geminiKey: config.geminiApiKey,
    }),
    endPhrase: () => store.getPhrases().end,
    dynamicVariables: store.dynamicVariables,
    memoriesForLive: () =>
      store.getProfile().optIn ? store.getMemories() : [],
    hasContact: (firstName: string) =>
      store
        .getContacts()
        .some(
          (c) =>
            c.enabled && c.firstName.toLowerCase() === firstName.toLowerCase(),
        ),
    matchTranscript(text: string) {
      return getMatcher().match(text);
    },
    matchSemantic(
      text: string,
      signal: AbortSignal,
      matched: readonly TranscriptMatch[] = [],
    ) {
      const result = getMatcher().matchSemantic(text, signal, matched);
      const current = revision;
      return result?.then((match) =>
        current === store.getRuleRevision() ? match : [],
      );
    },
    transcript: (id: string, message: VoiceTranscriptMessage) =>
      summaries.transcript(id, message),
    respond: simulated.respond,
    forget(id: string) {
      service.forget(id);
      clients.delete(id);
      pending.delete(id);
    },
    bind(id: string, send: (message: EscalationServerMessage) => void) {
      clients.set(id, send);
      for (const message of pending.get(id)?.values() ?? []) send(message);
      pending.delete(id);
      return () => {
        if (clients.get(id) !== send) return;
        clients.delete(id);
      };
    },
  };
}

export type SafetyRuntime = ReturnType<typeof registerSafety>;

export const escalationInput = z.object({
  type: z.literal("escalation.response"),
  id: z.uuid(),
  response: z.enum(["acknowledged", "declined"]),
});
