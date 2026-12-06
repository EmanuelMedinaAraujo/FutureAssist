import type { FastifyInstance } from "fastify";
import { z } from "zod";
import type { OpenAiCredentials } from "../openai-headers.js";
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
  credentials: OpenAiCredentials,
  reserve: (clientId: string) => LiveOwner | undefined,
  hasLive: (clientId: string) => boolean,
  readMemories: () => { text: string }[],
  {
    maxSessions = 4,
    startsPerMinute = 12,
    exchange = exchangeLiveOffer,
    attach = connectLiveCall,
    render = renderFarewell,
  } = {},
) {
  const starts: number[] = [];
  let active = 0;
  let cooldownUntil = 0;
  let farewell: Promise<Buffer | undefined> | undefined;
  function getFarewell() {
    farewell ??= render(credentials)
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
    const now = Date.now();
    while (starts[0] !== undefined && now - starts[0] >= 60_000) starts.shift();
    const limitedUntil = Math.max(
      cooldownUntil,
      starts.length >= startsPerMinute ? (starts[0] ?? now) + 60_000 : 0,
    );
    if (limitedUntil > now)
      return reply
        .header("Retry-After", String(Math.ceil((limitedUntil - now) / 1000)))
        .code(429)
        .send({
          error: "Mara’s voice service is rate limited. Try again shortly.",
        });
    if (active >= maxSessions)
      return reply
        .header("Retry-After", "5")
        .code(503)
        .send({ error: "Mara’s voice service is busy. Try again shortly." });
    const owner = reserve(parsed.clientId);
    if (!owner)
      return reply.code(409).send({
        error:
          "The simulator connection is unavailable or already has a voice call.",
      });

    active++;
    starts.push(now);
    let activeSlot = true;
    function release() {
      if (!activeSlot) return;
      activeSlot = false;
      active--;
      owner?.signal.removeEventListener("abort", release);
    }
    owner.signal.addEventListener("abort", release, { once: true });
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
      const greet = owner.shouldOffer?.() ?? false;
      const { session, transport, requestId } = await exchange(
        credentials,
        parsed.clientId,
        owner.name(),
        parsed.sdp,
        signal,
        undefined,
        greet,
      );
      await attach(
        credentials,
        session.id,
        owner,
        readMemories,
        signal,
        undefined,
        greet,
      );
      owner.log("live.session_attached", { requestId, ms: Date.now() - now });
      return { sdp: transport.sdp };
    } catch (problem) {
      release();
      const upstream = problem instanceof LiveApiError ? problem : undefined;
      owner.log("live.session_start_failed", {
        status: upstream?.status,
        requestId: upstream?.requestId,
        ms: Date.now() - now,
      });
      if (upstream?.status === 429) {
        const delay = upstream.retryAfter ?? 15;
        cooldownUntil = Math.max(cooldownUntil, Date.now() + delay * 1000);
        const error =
          "OpenAI is rate limited or the project reached a usage limit.";
        owner.error(error);
        return reply
          .header("Retry-After", String(delay))
          .code(429)
          .send({ error });
      }
      const message = upstream
        ? `${upstream.message} Check the OpenAI project's GPT-Live access and quota.`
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
