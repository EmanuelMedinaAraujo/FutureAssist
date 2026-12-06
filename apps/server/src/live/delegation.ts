import { randomUUID } from "node:crypto";
import { z } from "zod";
import type { PlaytestFields } from "../playtest-log.js";
import { normalizeTranscript } from "../transcript-matcher.js";
import { memoryTopics, type OpenAiEvent } from "./api.js";

const memoryArgs = z.strictObject({ topic: z.enum(memoryTopics) });
const callSchema = z.object({
  type: z.literal("function_call"),
  call_id: z.string().min(1).max(128),
  name: z.string(),
  arguments: z.string().max(512),
});
const responseId = z.object({ id: z.string().min(1) });
const topicWords = {
  books: /\b(?:book|books|novel|novels|reading|chapter|chapters)\b/u,
  music: /\b(?:music|songs?|playlists?|concerts?)\b/u,
  family: /\b(?:family|mom|mother|sister|dad|brother|anna)\b/u,
  hobbies: /\b(?:hobby|hobbies|baking|bake off|gardening|hiking|painting)\b/u,
} satisfies Record<(typeof memoryTopics)[number], RegExp>;

export function findLiveMemory(
  args: unknown,
  transcript: string | undefined,
  readMemories: () => { text: string }[],
) {
  const validated = memoryArgs.safeParse(args).data;
  if (!validated || !transcript) return { status: "unavailable" } as const;
  const { topic } = validated;
  const text = normalizeTranscript(transcript);
  if (
    !topicWords[topic].test(text) ||
    !/\b(?:remember|recall|told you|tell you|talked about|said about|last time)\b/u.test(
      text,
    ) ||
    /\b(?:not|never|forget|delete|unless|if)\b/u.test(text)
  )
    return { status: "unavailable" } as const;
  const match = readMemories().find(
    ({ text }) =>
      text.trim().length > 0 &&
      text.length <= 280 &&
      topicWords[topic].test(normalizeTranscript(text)),
  );
  return match
    ? ({ status: "found", memory: match.text } as const)
    : ({ status: "unavailable" } as const);
}

export function createLiveDelegation({
  send,
  log,
  readMemories,
  camera,
  epoch,
  textFor,
  active,
}: {
  send: (event: object) => unknown;
  log: (event: string, fields: PlaytestFields) => void;
  readMemories: () => { text: string }[];
  camera: () => object;
  epoch: () => number;
  textFor: (epoch: number, signal: AbortSignal) => Promise<string | undefined>;
  active: AbortSignal;
}) {
  const jobs = new Map<
    string,
    {
      epoch: number;
      at: number;
      signal: AbortSignal;
      timer: ReturnType<typeof setTimeout>;
      round?: {
        id: string;
        calls: Map<string, z.infer<typeof callSchema>>;
        completed: boolean;
      };
      calls: Set<string>;
    }
  >();
  const seen = new Set<string>();
  function finish(id: string, status: string) {
    const job = jobs.get(id);
    if (!job) return;
    clearTimeout(job.timer);
    jobs.delete(id);
    log("live.delegation_end", {
      delegation: id,
      status,
      ms: Date.now() - job.at,
    });
  }
  active.addEventListener(
    "abort",
    () => {
      for (const id of jobs.keys()) finish(id, "cancelled");
    },
    { once: true },
  );

  return (envelope: OpenAiEvent) => {
    if (active.aborted) return;
    if (envelope.type === "session.delegation.created") {
      const parsed = z
        .object({
          target: z.literal("responses"),
          id: z.string().min(1).max(128),
        })
        .safeParse(envelope.delegation).data;
      if (!parsed || seen.has(parsed.id) || jobs.size >= 8) return;
      seen.add(parsed.id);
      if (seen.size > 256) {
        const oldest = seen.values().next();
        if (!oldest.done) seen.delete(oldest.value);
      }
      jobs.set(parsed.id, {
        at: Date.now(),
        epoch: epoch(),
        calls: new Set(),
        signal: AbortSignal.any([active, AbortSignal.timeout(6500)]),
        timer: setTimeout(() => finish(parsed.id, "timeout"), 6500),
      });
      log("live.delegation_start", { delegation: parsed.id });
    }
    if (
      envelope.type !== "response.event" ||
      typeof envelope.delegation_id !== "string"
    )
      return;
    const id = envelope.delegation_id;
    const job = jobs.get(id);
    const event = z
      .looseObject({ type: z.string() })
      .safeParse(envelope.event).data;
    if (!job || !event || job.signal.aborted) return;
    if (event.type === "response.created") {
      const response = responseId.safeParse(event.response).data;
      if (response && job.round?.id !== response.id) {
        job.round = { id: response.id, calls: new Map(), completed: false };
      }
    }
    const round = job.round;
    if (!round || round.completed) return;
    if (event.type === "response.output_item.done") {
      const call = callSchema.safeParse(event.item).data;
      if (
        call &&
        (!event.response_id || event.response_id === round.id) &&
        !job.calls.has(call.call_id) &&
        job.calls.size < 8
      ) {
        job.calls.add(call.call_id);
        round.calls.set(call.call_id, call);
      }
    }
    if (responseId.safeParse(event.response).data?.id !== round.id) return;
    if (
      ["response.failed", "response.incomplete", "response.cancelled"].includes(
        event.type,
      )
    ) {
      finish(id, event.type);
    }
    if (event.type !== "response.completed") return;
    round.completed = true;
    if (!round.calls.size) {
      finish(id, "completed");
      return;
    }
    void (async () => {
      for (const call of round.calls.values()) {
        let args: unknown;
        try {
          args = JSON.parse(call.arguments);
        } catch {
          args = undefined;
        }
        let output: object = { status: "unavailable" };
        if (
          call.name === "find_conversation_memory" &&
          memoryArgs.safeParse(args).success
        ) {
          const text = await textFor(job.epoch, job.signal);
          if (!job.signal.aborted && epoch() === job.epoch)
            output = findLiveMemory(args, text, readMemories);
        }
        if (
          call.name === "read_camera_observations" &&
          epoch() === job.epoch &&
          z.strictObject({}).safeParse(args).success
        )
          output = camera();
        if (jobs.get(id) !== job || job.round !== round || job.signal.aborted)
          return;
        log("live.tool_result", {
          delegation: id,
          tool: call.name,
          status: "status" in output ? String(output.status) : "unavailable",
        });
        send({
          type: "response.item.create",
          event_id: randomUUID(),
          item: {
            type: "function_call_output",
            call_id: call.call_id,
            output: JSON.stringify(output),
          },
        });
      }
      send({ type: "response.create", event_id: randomUUID() });
    })().catch(() => finish(id, "error"));
  };
}
