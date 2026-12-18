import { loadEnvFile } from "node:process";
import { fileURLToPath } from "node:url";
import fastifyStatic from "@fastify/static";
import fastifyWebsocket from "@fastify/websocket";
import type {
  PreflightCheck,
  VoicePreflightResponse,
} from "@night-companion/shared";
import Fastify from "fastify";
import { ConfigError, parseConfig } from "./config.js";
import {
  elevenLabsRequest,
  type ProvisionedAgent,
  provisionAgent,
} from "./elevenlabs.js";
import { createHeartbeatTracker } from "./heartbeat.js";
import { registerLiveRoutes } from "./live/routes.js";
import { openAiCredentials } from "./openai-headers.js";
import { createPreflight } from "./preflight.js";
import { registerSafety } from "./safety/runtime.js";
import { selectedProvider, voiceOptions } from "./voice-selection.js";
import { registerVoiceSession } from "./voice-session.js";

export async function start() {
  for (const name of [".env.local", ".env"]) {
    try {
      loadEnvFile(new URL(`../../../${name}`, import.meta.url));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT")
        throw new ConfigError(
          `Could not read ${name}. Check its location and permissions.`,
        );
    }
  }

  const config = parseConfig(process.env);
  const app = Fastify();
  const allowedOrigin = config.gptLive?.origin;
  if (allowedOrigin)
    app.addHook("onRequest", async (request, reply) => {
      const path = request.url.split("?", 1)[0] ?? "";
      const protectedRoute =
        path === "/ws" ||
        (path.startsWith("/api/") && !["GET", "HEAD"].includes(request.method));
      if (protectedRoute && request.headers.origin !== allowedOrigin)
        return reply
          .code(403)
          .send({ error: "This browser origin is unavailable." });
    });
  const readiness: {
    agent?: ProvisionedAgent;
    check: PreflightCheck;
    prepare: () => Promise<PreflightCheck>;
  } = {
    check: {
      id: "assistant-agent",
      status: "error",
      hint: "Add ELEVENLABS_API_KEY to .env and restart the server.",
    },
    prepare() {
      if (!config.elevenLabsApiKey || readiness.agent)
        return Promise.resolve(readiness.check);
      provisioning ??= provisionElevenLabs(config.elevenLabsApiKey).finally(
        () => {
          provisioning = undefined;
        },
      );
      return provisioning;
    },
  };
  let provisioning: Promise<PreflightCheck> | undefined;
  async function provisionElevenLabs(apiKey: string) {
    try {
      const agent = await provisionAgent(
        elevenLabsRequest(apiKey),
        config.elevenLabsVoiceId,
        config.elevenLabsRealtimeModel,
      );
      readiness.agent = agent;
      readiness.check = {
        id: "assistant-agent",
        status: "ok",
        hint: `Mara is ready (${config.elevenLabsRealtimeModel}).`,
      };
      console.info("Mara provisioned.", {
        agentId: agent.agentId,
        voiceId: agent.voiceId,
      });
    } catch (error) {
      const hint =
        error instanceof Error
          ? error.message
          : "ElevenLabs provisioning failed.";
      readiness.check.hint = `${hint} Check Agents write and Voices read access, then restart.`;
      console.warn(readiness.check.hint);
    }
    return readiness.check;
  }
  const providers = voiceOptions(config);
  const initialProvider =
    providers.find(
      ({ id, configured }) => id === config.voiceProvider && configured,
    )?.id ??
    providers.find(({ configured }) => configured)?.id ??
    config.voiceProvider;
  const checks = new Map(
    providers.map(({ id }) => [
      id,
      createPreflight(
        { ...config, voiceProvider: id },
        fetch,
        readiness.prepare,
      ),
    ]),
  );
  const safety = registerSafety(app, config, {
    onIncident: (incident) => heartbeats.onIncident(incident),
  });
  registerVoiceSession(app, config, readiness, fetch, safety.dynamicVariables);
  await app.register(fastifyWebsocket, { options: { maxPayload: 32_768 } });

  const heartbeats = createHeartbeatTracker(
    safety,
    undefined,
    config.voiceProvider,
  );
  if (config.openAiApiKey)
    registerLiveRoutes(
      app,
      openAiCredentials(config.openAiApiKey, config),
      heartbeats.reserveLive,
      heartbeats.hasLive,
      safety.memoriesForLive,
      config.gptLive,
    );
  app.addHook("onClose", () => heartbeats.stop());
  app.get("/api/health", () => ({ ok: true }));
  app.get("/api/voice/providers", async (_request, reply) => {
    reply.header("Cache-Control", "no-store");
    return { provider: initialProvider, providers };
  });
  app.get("/api/preflight", async (request, reply) => {
    reply.header("Cache-Control", "no-store");
    const provider = selectedProvider(config, request.query, initialProvider);
    const preflight = provider && checks.get(provider);
    if (!provider || !preflight)
      return reply.code(400).send({ error: "Unknown voice provider." });
    return {
      ...(await preflight()),
      provider,
      providers,
    } satisfies VoicePreflightResponse;
  });
  app.get("/ws", { websocket: true }, heartbeats.track);

  if (process.env.NODE_ENV === "production") {
    await app.register(fastifyStatic, {
      root: fileURLToPath(new URL("../../web/dist/", import.meta.url)),
      index: false,
    });
    app.get("/", (_request, reply) =>
      reply.sendFile("index.html", { maxAge: 0 }),
    );
    app.setNotFoundHandler((request, reply) => {
      const path = request.url.split("?", 1)[0] ?? "";
      const namespace = path.split("/")[1];
      const isAppRoute =
        namespace !== "api" && namespace !== "ws" && namespace !== "assets";
      if (
        request.method === "GET" &&
        isAppRoute &&
        request.headers.accept?.includes("text/html")
      ) {
        return reply.sendFile("index.html", { maxAge: 0 });
      }
      return reply.code(404).send({ error: "Not found" });
    });
  }

  // Loopback by default: the API mints provider tokens and edits contacts, so
  // it must not face the network unless BIND_HOST asks for it. The container
  // sets BIND_HOST=:: and Compose publishes the port on 127.0.0.1 only.
  const bindHost = config.bindHost ?? "localhost";
  if (bindHost !== "::")
    await app.listen({ port: config.port, host: bindHost });
  else {
    // Dual-stack also covers localhost inside rootless containers. Fall back
    // on systems without IPv6.
    try {
      await app.listen({ port: config.port, host: "::" });
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code !== "EAFNOSUPPORT" && code !== "EADDRNOTAVAIL") throw error;
      await app.listen({ port: config.port, host: "0.0.0.0" });
    }
  }
  // Keep the address on the first line: terminals turn it into a clickable
  // link, and `podman compose` users see it without scrolling past the build
  // output. In development Vite serves the page and prints its own address.
  console.info(
    process.env.NODE_ENV === "production"
      ? `Night Companion is listening on port ${config.port}. Open http://${bindHost === "127.0.0.1" ? bindHost : "localhost"}:${config.port}/ in Chrome or Chromium.`
      : `Night Companion is listening on port ${config.port}.`,
  );
  for (const signal of ["SIGINT", "SIGTERM"] as const) {
    process.once(signal, () => {
      console.info(`Night Companion received ${signal} and is shutting down.`);
      void app.close().catch(() => {
        console.error("Night Companion could not complete its shutdown.");
        process.exitCode = 1;
      });
    });
  }
}

if (import.meta.main)
  start().catch((error: unknown) => {
    if (error instanceof ConfigError) console.error(error.message);
    else if ((error as NodeJS.ErrnoException).code === "EADDRINUSE") {
      console.error(
        "The configured port is in use. Stop the other service or set a different PORT.",
      );
    } else
      console.error(
        "Night Companion could not start. Check the build and server configuration.",
      );
    process.exitCode = 1;
  });
