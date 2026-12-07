import { randomUUID } from "node:crypto";
import { EventEmitter } from "node:events";
import { zstdDecompressSync } from "node:zlib";
import { liveFarewell } from "@night-companion/shared";
import Fastify from "fastify";
import { afterEach, describe, expect, it, vi } from "vitest";
import type WebSocket from "ws";
import {
  exchangeLiveOffer,
  liveSessionConfig,
  type OpenAiEvent,
  renderFarewell,
  verifyLiveIntent,
} from "./api.js";
import { connectLiveCall, createLiveNotices, type LiveOwner } from "./call.js";
import { createLiveDelegation } from "./delegation.js";
import { registerLiveRoutes } from "./routes.js";
import {
  createLiveTurns,
  LIVE_TURN_MAX_AGE_MS,
  reconcileLiveIntent,
} from "./turns.js";

afterEach(() => vi.useRealTimers());

describe("mocked GPT-Live signaling", () => {
  it("makes the phone call explicit in a fresh parking offer without seeding a reconnect", () => {
    const seed = liveSessionConfig("Lena", randomUUID(), true).input?.[0]
      ?.content[0]?.text;
    expect(seed).toContain(
      "Shall I call your phone and stay with you until you reach the lift?",
    );
    expect(seed).not.toMatch(/<\/?say\b/i);
    expect(liveSessionConfig("Lena", randomUUID()).input).toBeUndefined();
  });
  it("creates the unified session and returns only the SDP to the owning browser", async () => {
    const app = Fastify();
    const clientId = randomUUID();
    const signal = new AbortController().signal;
    const owner: LiveOwner = {
      signal,
      name: () => "Lena",
      install: vi.fn(),
      error: vi.fn(),
      log: vi.fn(),
      turnEnd: vi.fn(),
      transcript: vi.fn(),
      observe: (event) => event,
      camera: () => ({}),
    };
    const request = vi.fn<typeof fetch>().mockResolvedValue(
      Response.json(
        {
          session: { id: "live_mock", private: "never return" },
          transport: { type: "webrtc", sdp: "test answer" },
        },
        { status: 201 },
      ),
    );
    const attach = vi.fn().mockResolvedValue(undefined);
    const credentials = {
      key: "test-server-key",
      organization: "org-demo",
      project: "proj_demo",
    };
    registerLiveRoutes(
      app,
      credentials,
      (candidate) => (candidate === clientId ? owner : undefined),
      () => true,
      () => [],
      {
        exchange: (access, id, name, sdp, signal) =>
          exchangeLiveOffer(access, id, name, sdp, signal, request),
        attach,
      },
    );

    try {
      const offer = "v=0\r\nm=audio 9 UDP/TLS/RTP/SAVPF 111\r\n";
      const other = await app.inject({
        method: "POST",
        url: "/api/voice/live",
        payload: { clientId: randomUUID(), sdp: offer },
      });
      expect(other.statusCode).toBe(409);
      expect(request).not.toHaveBeenCalled();
      const reply = await app.inject({
        method: "POST",
        url: "/api/voice/live",
        payload: {
          clientId,
          sdp: offer,
          session: { model: "untrusted override" },
        },
      });
      expect(reply.statusCode).toBe(200);
      expect(reply.json()).toEqual({ sdp: "test answer" });
      expect(reply.headers["cache-control"]).toBe("no-store");
      expect(attach).toHaveBeenCalledWith(
        credentials,
        "live_mock",
        owner,
        expect.any(Function),
        expect.any(AbortSignal),
        undefined,
        false,
      );
      const [url, options] = request.mock.calls[0] ?? [];
      expect(url).toBe("https://api.openai.com/v1/live/sessions");
      expect(new Headers(options?.headers).get("authorization")).toBe(
        "Bearer test-server-key",
      );
      expect(new Headers(options?.headers).get("openai-project")).toBe(
        "proj_demo",
      );
      expect(new Headers(options?.headers).get("openai-organization")).toBe(
        "org-demo",
      );
      const body = JSON.parse(String(options?.body));
      expect(body.transport).toEqual({ type: "webrtc", sdp: offer });
      expect(body.session).toMatchObject({
        model: "gpt-live-1.1",
        store: false,
        client: {
          data_channel: {
            allowed_client_events: [],
            allowed_server_events: [
              { type: "session.started" },
              { type: "session.output_transcript.delta" },
              { type: "session.closed" },
            ],
          },
        },
        delegation: { type: "responses" },
        triggers: [
          { type: "decisions", event_type: "session.input_transcript.delta" },
        ],
      });
      expect(
        body.session.delegation.responses.tools.map(
          ({ name }: { name: string }) => name,
        ),
      ).toEqual(["find_conversation_memory", "read_camera_observations"]);
      expect(JSON.stringify(body)).not.toContain("test-server-key");
    } finally {
      await app.close();
    }
  });

  it("waits for the transcription session, forwards reflected PCM, and closes both transports", async () => {
    class Socket extends EventEmitter {
      readyState = 0;
      bufferedAmount = 0;
      send = vi.fn();
      open() {
        this.readyState = 1;
        this.emit("open");
      }
      close() {
        if (this.readyState === 3) return;
        this.readyState = 3;
        this.emit("close");
      }
      receive(event: OpenAiEvent) {
        this.emit("message", Buffer.from(JSON.stringify(event)));
      }
      messages() {
        return this.send.mock.calls.map(([raw]) => JSON.parse(raw));
      }
    }
    const sideband = new Socket();
    const asr = new Socket();
    const startup = new AbortController();
    const ownership = new AbortController();
    const install = vi.fn<LiveOwner["install"]>();
    const transcript = vi.fn<LiveOwner["transcript"]>();
    const error = vi.fn();
    const attach = connectLiveCall(
      { key: "server-key" },
      "live_test",
      {
        signal: ownership.signal,
        name: () => "Lena",
        install,
        error,
        transcript,
        log: vi.fn(),
        turnEnd: vi.fn(),
        observe: (event) => event,
        camera: () => ({ status: "unavailable" }),
      },
      () => [],
      startup.signal,
      (path) =>
        (path.endsWith("/attach") ? sideband : asr) as unknown as WebSocket,
    );
    try {
      sideband.open();
      asr.open();
      expect(asr.messages()).toEqual([
        expect.objectContaining({
          type: "session.update",
          session: expect.objectContaining({ type: "transcription" }),
        }),
      ]);
      expect(install).not.toHaveBeenCalled();
      asr.receive({ type: "session.updated" });
      await attach;
      expect(install).toHaveBeenCalledTimes(1);
      sideband.receive({
        type: "session.input_audio.append",
        audio: "AAABAA==",
      });
      expect(asr.messages().at(-1)).toEqual({
        type: "input_audio_buffer.append",
        audio: "AAABAA==",
      });
      asr.receive({
        type: "input_audio_buffer.speech_started",
        item_id: "one",
      });
      asr.receive({
        type: "conversation.item.input_audio_transcription.delta",
        item_id: "one",
        delta: "Stay",
      });
      expect(transcript).not.toHaveBeenCalled();
      asr.receive({
        type: "input_audio_buffer.speech_stopped",
        item_id: "one",
      });
      asr.receive({
        type: "conversation.item.input_audio_transcription.completed",
        item_id: "one",
        transcript: "Stay with me.",
      });
      expect(transcript).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({ id: "one", text: "Stay with me." }),
        expect.any(Function),
      );
      install.mock.calls[0]?.[0].notify({
        type: "session.close_voice",
        reason: "safe_arrival",
        afterReply: true,
      });
      expect(sideband.messages().at(-1)).toEqual({
        type: "session.input_audio.mute",
      });
      ownership.abort();
      expect(asr.readyState).toBe(3);
      expect(sideband.messages().at(-1)).toMatchObject({
        type: "session.close",
      });
      sideband.receive({ type: "session.closed" });
      expect(sideband.readyState).toBe(3);
      expect(error).not.toHaveBeenCalled();
    } finally {
      ownership.abort();
      sideband.close();
      asr.close();
    }
  });
});

function decision(source: string, choice: string) {
  return {
    type: "decision.event",
    delegation_id: null,
    trigger_id: "trg_live",
    source_event_type: "session.input_transcript.delta",
    source_event_id: source,
    event: {
      type: "decision.completed",
      decision: {
        answers: [{ type: "choice", name: "companion_intent", choice }],
      },
    },
  };
}

describe("mocked microphone turn and Decisions boundaries", () => {
  it("checks a result against the complete turn and ignores partials and duplicates", () => {
    vi.useFakeTimers();
    const final = vi.fn();
    const end = vi.fn();
    const turns = createLiveTurns({ final, end });
    turns.asr({ type: "input_audio_buffer.speech_started", item_id: "one" });
    turns.observe({
      type: "session.input_transcript.delta",
      event_id: "a",
      delta: "Yes",
      end_ms: 300,
    });
    turns.observe(decision("a", "accept"));
    turns.asr({
      type: "conversation.item.input_audio_transcription.delta",
      item_id: "one",
      delta: "Yes",
    });
    expect(final).not.toHaveBeenCalled();
    turns.observe({
      type: "session.input_transcript.delta",
      event_id: "b",
      delta: ", but please don't stay.",
      end_ms: 900,
    });
    turns.asr({ type: "input_audio_buffer.speech_stopped", item_id: "one" });
    const completed = {
      type: "conversation.item.input_audio_transcription.completed",
      item_id: "one",
      transcript: "Yes, but please don't stay.",
    };
    turns.asr(completed);
    turns.asr(completed);
    turns.asr({ type: "input_audio_buffer.speech_stopped", item_id: "one" });
    expect(end).toHaveBeenCalledExactlyOnceWith("one");
    expect(final).toHaveBeenCalledTimes(1);
    const turn = final.mock.calls[0]?.[0];
    expect(turn.advisory()).toBeUndefined();
    turns.observe(decision("b", "decline"));
    expect(turn.advisory()).toBe("decline");
    expect(reconcileLiveIntent("accept", turn.advisory())).toBe("unclear");
    expect(reconcileLiveIntent("unclear", "accept")).toBe("unclear");
  });

  it("expires missing or delayed finals and invalidates a verified turn on newer speech", () => {
    vi.useFakeTimers();
    const final = vi.fn();
    const turns = createLiveTurns({ final, end: vi.fn() });
    function utter(id: string) {
      turns.asr({ type: "input_audio_buffer.speech_started", item_id: id });
      turns.asr({ type: "input_audio_buffer.speech_stopped", item_id: id });
    }
    function finish(id: string) {
      turns.asr({
        type: "conversation.item.input_audio_transcription.completed",
        item_id: id,
        transcript: "Stay with me.",
      });
    }
    utter("timeout");
    vi.advanceTimersByTime(LIVE_TURN_MAX_AGE_MS);
    finish("timeout");
    expect(final).not.toHaveBeenCalled();
    utter("older");
    utter("newer");
    finish("older");
    finish("newer");
    expect(final).toHaveBeenCalledTimes(1);
    const turn = final.mock.calls[0]?.[0];
    expect(turn.current()).toBe(true);
    turns.asr({
      type: "input_audio_buffer.speech_started",
      item_id: "correction",
    });
    expect(turn.current()).toBe(false);
    expect(turn.signal.aborted).toBe(true);
  });
});

describe("mocked managed Responses", () => {
  function run(optIn: boolean) {
    vi.useFakeTimers();
    const send = vi.fn();
    const log = vi.fn();
    const active = new AbortController();
    const readMemories = vi.fn(() =>
      optIn
        ? [
            { text: "She and Anna trade road-trip playlists." },
            { text: "She is reading a mystery novel." },
          ]
        : [],
    );
    const { receive, requestLookup } = createLiveDelegation({
      send,
      log,
      readMemories,
      camera: () => ({ status: "unavailable" }),
      epoch: () => 1,
      textFor: async () =>
        "What did I tell you about the book I've been reading?",
      active: active.signal,
    });
    function nested(event: OpenAiEvent) {
      receive({ type: "response.event", delegation_id: "one", event });
    }
    function begin() {
      receive({
        type: "session.delegation.created",
        delegation: { target: "responses", id: "one" },
      });
      nested({ type: "response.created", response: { id: "first" } });
    }
    return { send, log, nested, begin, readMemories, active, requestLookup };
  }

  it("requests a fallback lookup once for a current finalized ask and leaves an existing delegation alone", () => {
    const first = run(true);
    first.requestLookup("Please do not show me the cameras.");
    expect(first.send).not.toHaveBeenCalled();
    first.requestLookup("Mara, show me the cameras. Who's out there?");
    first.requestLookup("Mara, show me the cameras. Who's out there?");
    expect(first.send.mock.calls.map(([event]) => event.type)).toEqual([
      "response.item.create",
      "response.create",
    ]);
    const second = run(true);
    second.begin();
    second.requestLookup("Do you remember the book I told you about?");
    expect(second.send).not.toHaveBeenCalled();
    second.nested({ type: "response.completed", response: { id: "first" } });
    expect(second.send.mock.calls.map(([event]) => event.type)).toEqual([
      "response.item.create",
      "response.create",
    ]);
    second.active.abort();
  });

  it.each([true, false])(
    "returns one relevant result, with consent set to %s, and only continues once",
    async (optIn) => {
      const { send, log, nested, begin } = run(optIn);
      begin();
      const item = {
        type: "function_call",
        call_id: "call_one",
        name: "find_conversation_memory",
        arguments: '{"topic":"books"}',
      };
      nested({
        type: "response.function_call_arguments.delta",
        delta: '{"topic":"books"}',
      });
      expect(send).not.toHaveBeenCalled();
      nested({ type: "response.output_item.done", item });
      nested({ type: "response.output_item.done", item });
      nested({ type: "response.completed", response: { id: "first" } });
      nested({ type: "response.completed", response: { id: "first" } });
      await Promise.resolve();
      expect(send.mock.calls.map(([event]) => event.type)).toEqual([
        "response.item.create",
        "response.create",
      ]);
      const output = JSON.parse(send.mock.calls[0]?.[0].item.output);
      expect(output).toEqual(
        optIn
          ? { status: "found", memory: "She is reading a mystery novel." }
          : { status: "unavailable" },
      );
      nested({ type: "response.created", response: { id: "second" } });
      vi.advanceTimersByTime(220);
      nested({ type: "response.completed", response: { id: "second" } });
      expect(log).toHaveBeenLastCalledWith("live.delegation_end", {
        delegation: "one",
        status: "completed",
        ms: 220,
        toolCalls: 1,
      });
    },
  );

  it("rejects extra arguments and ignores tool delivery after timeout", () => {
    const { send, log, nested, begin, readMemories } = run(true);
    begin();
    nested({
      type: "response.output_item.done",
      item: {
        type: "function_call",
        call_id: "bad",
        name: "find_conversation_memory",
        arguments: '{"topic":"books","overrideConsent":true}',
      },
    });
    nested({ type: "response.completed", response: { id: "first" } });
    expect(readMemories).not.toHaveBeenCalled();
    expect(send.mock.calls[0]?.[0].item.output).toBe(
      '{"status":"unavailable"}',
    );
    vi.advanceTimersByTime(6500);
    nested({ type: "response.created", response: { id: "late" } });
    nested({ type: "response.completed", response: { id: "late" } });
    expect(send).toHaveBeenCalledTimes(2);
    expect(log).toHaveBeenLastCalledWith("live.delegation_end", {
      delegation: "one",
      status: "timeout",
      ms: 6500,
      toolCalls: 1,
    });
  });
});

it("queues an eight-metre warning during speech, and discards queued notices when the farewell begins", () => {
  vi.useFakeTimers();
  const announce = vi.fn();
  const queue = createLiveNotices({ announce, observe: (event) => event });
  const warning = {
    type: "scene.announce",
    urgency: "high",
    trackId: "walker",
    event: {
      type: "approach",
      direction: "behind",
      distance_m: 8,
      behaviour: "walking",
    },
  } as const;
  queue.state("speaking");
  queue.notify(warning);
  queue.generated();
  vi.advanceTimersByTime(800);
  expect(announce).not.toHaveBeenCalled();
  queue.state("listening");
  expect(announce).toHaveBeenCalledExactlyOnceWith(
    expect.stringMatching(/behind, about 8 metres/i),
  );
  expect(announce.mock.calls[0]?.[0]).not.toMatch(
    /keep (?:her )?moving|hurry/i,
  );
  queue.state("speaking");
  queue.notify({ ...warning, trackId: "other" });
  queue.notify({
    type: "session.close_voice",
    reason: "safe_arrival",
    afterReply: true,
  });
  vi.advanceTimersByTime(3000);
  queue.state("listening");
  expect(announce).toHaveBeenCalledTimes(1);
});

it("confirms a contact once at the next pause after the server acknowledges it", () => {
  vi.useFakeTimers();
  const announce = vi.fn();
  const queue = createLiveNotices({ announce, observe: (event) => event });
  const alert = {
    id: "friend-phone",
    incidentId: "incident",
    contactId: "anna",
    firstName: "Anna",
    userName: "Lena",
    status: "ringing",
  } as const;
  const confirmation = {
    type: "escalation.notice",
    notice: {
      type: "covert",
      text: "[COVERT_ACTION contacts_alerted name=Anna status=acknowledged]",
      acknowledgement: {
        incidentId: alert.incidentId,
        firstName: alert.firstName,
      },
    },
  } as const;

  queue.state("listening");
  queue.notify({ type: "escalation.phone", alert });
  expect(announce).not.toHaveBeenCalled();

  queue.state("speaking");
  queue.speech(true);
  queue.notify(confirmation);
  queue.notify(confirmation);
  vi.advanceTimersByTime(11_000);
  queue.state("listening");
  expect(announce).not.toHaveBeenCalled();
  queue.speech(false);
  vi.advanceTimersByTime(250);
  queue.flush();
  expect(announce).toHaveBeenCalledExactlyOnceWith(
    expect.stringContaining("By the way, I was able to contact Anna."),
  );

  vi.advanceTimersByTime(3000);
  queue.notify(confirmation);
  queue.flush();
  expect(announce).toHaveBeenCalledTimes(1);
});

it.each([
  ["ready", "she can step out now"],
  ["parking", "stay seated until the car is parked"],
  ["outside", "She is already outside"],
] as const)(
  "uses the %s phone handover cue and drops a queued ringing announcement on pickup",
  (exitStatus, cue) => {
    const announce = vi.fn();
    const queue = createLiveNotices({ announce, observe: (event) => event });
    queue.state("speaking");
    queue.notify({
      type: "session.state",
      sessionId: "walk",
      state: "COMPANION_CAR",
      onPhone: false,
      ringing: true,
    });
    queue.notify({
      type: "session.state",
      sessionId: "walk",
      state: "COMPANION_PHONE",
      onPhone: true,
      ringing: false,
    });
    queue.notify({
      type: "session.event",
      event: "handover_to_phone",
      exitStatus,
    });
    expect(announce).not.toHaveBeenCalled();
    queue.state("listening");
    expect(announce).toHaveBeenCalledExactlyOnceWith(
      expect.stringContaining(cue),
    );
    expect(announce.mock.calls[0]?.[0]).toContain("Hi, it's Mara.");
    expect(announce.mock.calls[0]?.[0]).toContain("Give lift directions once");
  },
);

it.each([liveFarewell, "Unverified wording."])(
  "releases a farewell WAV only for the expected spoken transcript (%s)",
  async (transcript) => {
    const mock = new EventEmitter() as unknown as WebSocket;
    Object.assign(mock, { readyState: 1, send: vi.fn(), close: vi.fn() });
    const promise = renderFarewell({ key: "mock" }, () => mock);
    const event = (value: OpenAiEvent) =>
      mock.emit("message", Buffer.from(JSON.stringify(value)));
    event({ type: "session.created" });
    event({ type: "session.updated" });
    event({
      type: "response.output_audio.delta",
      delta: Buffer.alloc(8000).toString("base64"),
    });
    event({ type: "response.output_audio_transcript.done", transcript });
    event({ type: "response.done", response: { status: "completed" } });
    const clip = await promise;
    expect(clip?.toString("ascii", 0, 4)).toBe(
      transcript === liveFarewell ? "RIFF" : undefined,
    );
  },
);

it("limits both concurrent calls and starts per minute", async () => {
  const app = Fastify();
  const slots: AbortController[] = [];
  const exchange = vi.fn().mockResolvedValue({
    session: { id: "live_mock" },
    transport: { type: "webrtc", sdp: "test answer" },
  });
  registerLiveRoutes(
    app,
    { key: "mock" },
    () => {
      const controller = new AbortController();
      slots.push(controller);
      return {
        signal: controller.signal,
        name: () => "Lena",
        install: vi.fn(),
        error: () => controller.abort(),
        log: vi.fn(),
        turnEnd: vi.fn(),
        transcript: vi.fn(),
        observe: (event) => event,
        camera: () => ({}),
      };
    },
    () => true,
    () => [],
    {
      exchange,
      attach: vi.fn().mockResolvedValue(undefined),
      maxSessions: 1,
      startsPerMinute: 2,
    },
  );
  const origin = await app.listen({ host: "127.0.0.1", port: 0 });
  const start = () =>
    fetch(`${origin}/api/voice/live`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        clientId: randomUUID(),
        sdp: "v=0\r\nm=audio 9 UDP/TLS/RTP/SAVPF 111\r\n",
      }),
    });
  try {
    expect((await start()).status).toBe(200);
    expect((await start()).status).toBe(503);
    slots[0]?.abort();
    expect((await start()).status).toBe(200);
    slots[1]?.abort();
    const limited = await start();
    expect(limited.status).toBe(429);
    expect(Number(limited.headers.get("retry-after"))).toBeGreaterThan(0);
    expect(exchange).toHaveBeenCalledTimes(2);
  } finally {
    for (const slot of slots) slot.abort();
    await app.close();
  }
});

it("rechecks whether Lena stepped out while the pickup greeting was queued", () => {
  const announce = vi.fn();
  const queue = createLiveNotices({
    announce,
    observe: (event) => event,
    phoneExitStatus: () => "outside",
  });
  queue.state("speaking");
  queue.notify({
    type: "session.event",
    event: "handover_to_phone",
    exitStatus: "ready",
  });
  queue.state("listening");
  expect(announce).toHaveBeenCalledExactlyOnceWith(
    expect.stringContaining("She is already outside"),
  );
  expect(announce.mock.calls[0]?.[0]).not.toContain("step out now");
});

it("compresses large standalone Responses JSON and keeps the model's completion bounded", async () => {
  const request = vi.fn<typeof fetch>().mockResolvedValue(
    Response.json({
      status: "completed",
      output: [
        {
          type: "message",
          content: [{ type: "output_text", text: '{"intent":"accept"}' }],
        },
      ],
    }),
  );
  const text = "Having you along would put me at ease. ".repeat(45);
  const result = await verifyLiveIntent(
    { key: "mock" },
    text,
    "offer",
    new AbortController().signal,
    request,
  );
  expect(result).toBe("accept");
  const [url, options] = request.mock.calls[0] ?? [];
  expect(url).toBe("https://api.openai.com/v1/responses");
  expect(new Headers(options?.headers).get("content-encoding")).toBe("zstd");
  expect(
    JSON.parse(
      zstdDecompressSync(Buffer.from(options?.body as Uint8Array)).toString(),
    ),
  ).toMatchObject({
    input: text,
    max_output_tokens: 64,
    reasoning: { effort: "none" },
    store: false,
  });
});
