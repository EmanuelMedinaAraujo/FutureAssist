import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { normalizeTranscript } from "../transcript-matcher.js";
import type { MemoryStore } from "./store.js";

export const firstName = z
  .string()
  .trim()
  .min(1)
  .max(40)
  .regex(/^[\p{L}\p{M}][\p{L}\p{M}'’-]*$/u);
const profile = z.strictObject({
  name: z
    .string()
    .trim()
    .min(1)
    .max(60)
    .regex(/^[\p{L}\p{M} .'’-]+$/u),
  optIn: z.boolean(),
});
const contact = z.strictObject({
  firstName,
  relation: z.string().trim().min(1).max(60),
  enabled: z.boolean(),
});
const phrase = z
  .string()
  .trim()
  .min(3)
  .max(120)
  .refine((value) => normalizeTranscript(value).length >= 3);
const phrases = z
  .strictObject({ deterrent: phrase, alertFriends: phrase, end: phrase })
  .refine(
    (values) =>
      new Set(Object.values(values).map(normalizeTranscript)).size === 3,
  );
const order = z.strictObject({ ids: z.array(z.uuid()).max(100) });
const id = z.object({ id: z.uuid() });
const memoryId = z.object({ id: z.coerce.number().int().positive() });

export function registerSettings(
  app: FastifyInstance,
  store: MemoryStore,
  telegramEnabled: boolean,
) {
  app.register(
    async (api) => {
      api.addHook("onRequest", (_request, reply, done) => {
        reply.header("Cache-Control", "no-store");
        done();
      });
      api.get("/", () => ({
        profile: store.getProfile(),
        contacts: store.getPublicContacts(),
        phrases: store.getPhrases(),
        memories: store.getMemories(),
        sessions: store.getSessions(),
        telegramEnabled,
      }));
      api.put("/profile", (request, reply) => {
        const parsed = profile.safeParse(request.body);
        if (!parsed.success)
          return reply
            .code(400)
            .send({ error: "Enter a valid profile name and opt-in choice." });
        store.updateProfile(parsed.data);
        return parsed.data;
      });
      api.put("/phrases", (request, reply) => {
        const parsed = phrases.safeParse(request.body);
        if (!parsed.success)
          return reply.code(400).send({
            error: "Enter three distinct phrases between 3 and 120 characters.",
          });
        store.updatePhrases(parsed.data);
        return parsed.data;
      });
      api.post("/contacts", (request, reply) => {
        const parsed = contact.safeParse(request.body);
        if (!parsed.success)
          return reply.code(400).send({
            error: "Enter a first name without spaces and a relationship.",
          });
        if (store.getContacts().length >= 100)
          return reply.code(409).send({ error: "The contact list is full." });
        const contactId = store.addContact(parsed.data);
        return reply.code(201).send({ id: contactId });
      });
      api.put("/contacts/order", (request, reply) => {
        const parsed = order.safeParse(request.body);
        if (!parsed.success)
          return reply
            .code(400)
            .send({ error: "Supply each contact ID once, in priority order." });
        if (!store.reorderContacts(parsed.data.ids))
          return reply.code(409).send({
            error: "The contact list changed. Reload settings and try again.",
          });
        return { ok: true };
      });
      api.put("/contacts/:id", (request, reply) => {
        const params = id.safeParse(request.params);
        const parsed = contact.safeParse(request.body);
        if (!params.success || !parsed.success)
          return reply.code(400).send({
            error: "Enter a first name without spaces and a relationship.",
          });
        if (!store.updateContact(params.data.id, parsed.data))
          return reply.code(404).send({ error: "Contact not found." });
        return { ok: true };
      });
      api.delete("/contacts/:id", (request, reply) => {
        const params = id.safeParse(request.params);
        if (!params.success)
          return reply.code(400).send({ error: "Invalid contact ID." });
        if (!store.deleteContact(params.data.id))
          return reply.code(404).send({ error: "Contact not found." });
        return { ok: true };
      });
      api.post("/contacts/:id/link", (request, reply) => {
        if (!telegramEnabled)
          return reply.code(503).send({ error: "Telegram is disabled." });
        const params = id.safeParse(request.params);
        if (!params.success)
          return reply.code(400).send({ error: "Invalid contact ID." });
        const link = store.makeLinkCode(params.data.id);
        if (!link) return reply.code(404).send({ error: "Contact not found." });
        return link;
      });
      api.delete("/contacts/:id/link", (request, reply) => {
        const params = id.safeParse(request.params);
        if (!params.success)
          return reply.code(400).send({ error: "Invalid contact ID." });
        if (!store.unlinkTelegram(params.data.id))
          return reply.code(404).send({ error: "Contact not found." });
        return { ok: true };
      });
      api.delete("/memories/:id", (request, reply) => {
        const params = memoryId.safeParse(request.params);
        if (!params.success)
          return reply.code(400).send({ error: "Invalid memory ID." });
        if (!store.deleteMemory(params.data.id))
          return reply.code(404).send({ error: "Memory not found." });
        return { ok: true };
      });
    },
    { prefix: "/api/settings" },
  );
}
