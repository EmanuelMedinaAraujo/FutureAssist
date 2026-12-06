import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { exchangeLiveOffer, LiveApiError, renderFarewell } from "./api.js";
import { connectLiveCall, type LiveOwner } from "./call.js";

const ownerId = z.object({ clientId: z.uuid() });
const offer = ownerId.extend({
  sdp: z
    .string()
    .max(64_000)
    .startsWith("v=0")
    .refine((sdp) => /\bm=audio /u.test(sdp)),
});

export function registerLiveRoutes(
  app: FastifyInstance,
  key: string,
  reserve: (clientId: string) => LiveOwner | undefined,
  hasLive: (clientId: string) => boolean,
  readMemories: () => { text: string }[],
  exchange = exchangeLiveOffer,
  attach = connectLiveCall,
  render = renderFarewell,
) {
  let farewell: Promise<Buffer | undefined> | undefined;
  function getFarewell() {
    farewell ??= render(key)
      .catch(() => undefined)
      .then((clip) => {
        if (!clip) farewell = undefined;
        return clip;
      });
    return farewell;
  }

  app.post("/api/voice/live", { bodyLimit: 80_000 }, async (request, reply) => {
    reply.header("Cache-Control", "no-store");
    const parsed = offer.safeParse(request.body).data;
    if (!parsed) return reply.code(400).send({ error: "Invalid voice offer." });
    const owner = reserve(parsed.clientId);
    if (!owner)
      return reply.code(409).send({
        error:
          "The simulator connection is unavailable or already has a voice call.",
      });

    const startup = new AbortController();
    reply.raw.once("close", () => {
      if (!reply.raw.writableFinished) {
        startup.abort();
        owner.error("Mara’s GPT-Live connection was cancelled.");
      }
    });
    const signal = AbortSignal.any([
      owner.signal,
      startup.signal,
      AbortSignal.timeout(14_000),
    ]);
    try {
      const { session, transport } = await exchange(
        key,
        parsed.clientId,
        owner.name(),
        parsed.sdp,
        signal,
      );
      await attach(key, session.id, owner, readMemories, signal);
      return { sdp: transport.sdp };
    } catch (problem) {
      const message =
        problem instanceof LiveApiError
          ? `${problem.message} Check the OpenAI project's GPT-Live access and quota.`
          : "Could not initialize Mara’s GPT-Live voice connections.";
      owner.error(message);
      return reply.code(502).send({ error: message });
    }
  });

  app.post("/api/voice/live/farewell", async (request, reply) => {
    reply.header("Cache-Control", "no-store");
    const parsed = ownerId.safeParse(request.body).data;
    if (!parsed || !hasLive(parsed.clientId)) return reply.code(404).send();
    const clip = await getFarewell();
    if (!clip || !hasLive(parsed.clientId)) return reply.code(503).send();
    return reply.type("audio/wav").send(clip);
  });
}
