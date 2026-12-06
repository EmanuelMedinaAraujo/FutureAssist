import { z } from "zod";
import type { LiveIntent } from "../companion-session.js";
import { normalizeTranscript } from "../transcript-matcher.js";
import { intentLabel, type OpenAiEvent } from "./api.js";

export const LIVE_TURN_MAX_AGE_MS = 4500;
const turnId = z.string().min(1).max(128);
const decisions = z.object({
  delegation_id: z.null(),
  trigger_id: z.string().min(1),
  source_event_type: z.literal("session.input_transcript.delta"),
  source_event_id: z.string(),
  event: z.object({
    type: z.literal("decision.completed"),
    decision: z.object({
      answers: z
        .array(
          z.object({
            type: z.literal("choice"),
            name: z.literal("companion_intent"),
            choice: intentLabel,
          }),
        )
        .length(1),
    }),
  }),
});

export type VerifiedTurn = {
  id: string;
  text: string;
  endedAt: number;
  signal: AbortSignal;
  current: () => boolean;
  advisory: () => LiveIntent | undefined;
};

export function createLiveTurns({
  start,
  end,
  final,
}: {
  start?: () => void;
  end: (id: string) => void;
  final: (turn: VerifiedTurn) => void;
}) {
  let epoch = 0;
  let latest:
    | {
        id: string;
        startedAt: number;
        endedAt?: number;
        text?: string;
        lifetime: AbortController;
      }
    | undefined;
  const fragments: {
    id: string;
    delta: string;
    endMs: number;
    at: number;
    choice?: LiveIntent;
  }[] = [];
  const seen = new Set<string>();
  const firstFinal = new EventTarget();

  function cancel() {
    latest?.lifetime.abort();
    latest = undefined;
    epoch++;
    firstFinal.dispatchEvent(new Event("change"));
  }

  function asr(event: OpenAiEvent) {
    const id = turnId.safeParse(event.item_id).data;
    if (!id) return;
    if (event.type === "input_audio_buffer.speech_started") {
      if (seen.has(id)) return;
      seen.add(id);
      // A newer utterance supersedes any pending transcription or interpretation.
      cancel();
      latest = { id, startedAt: Date.now(), lifetime: new AbortController() };
      start?.();
      return;
    }
    const turn = latest;
    if (turn?.id !== id) return;
    if (
      event.type === "input_audio_buffer.speech_stopped" &&
      turn.endedAt === undefined
    ) {
      turn.endedAt = Date.now();
      end(id);
    }
    if (event.type === "conversation.item.input_audio_transcription.failed") {
      if (turn.endedAt === undefined) end(id);
      cancel();
    }
    if (
      event.type !== "conversation.item.input_audio_transcription.completed" ||
      turn.endedAt === undefined ||
      turn.text !== undefined
    )
      return;
    if (
      typeof event.transcript !== "string" ||
      !event.transcript.trim() ||
      event.transcript.length > 4096 ||
      Date.now() - turn.endedAt >= LIVE_TURN_MAX_AGE_MS
    )
      return;
    const text = event.transcript.trim();
    turn.text = text;
    firstFinal.dispatchEvent(new Event("change"));
    const signal = AbortSignal.any([
      turn.lifetime.signal,
      AbortSignal.timeout(LIVE_TURN_MAX_AGE_MS - (Date.now() - turn.endedAt)),
    ]);
    final({
      id,
      text,
      signal,
      endedAt: turn.endedAt,
      current: () =>
        latest === turn &&
        !signal.aborted &&
        Date.now() - (turn.endedAt ?? 0) < LIVE_TURN_MAX_AGE_MS,
      advisory() {
        // The two services do not share item IDs. Require the complete
        // normalized ASR text and the source of the last matching fragment.
        const recent = fragments.filter(({ at }) => at >= turn.startedAt - 250);
        const normalized = normalizeTranscript(text);
        for (let index = recent.length - 1; index >= 0; index--) {
          if (
            normalizeTranscript(
              recent
                .slice(index)
                .map(({ delta }) => delta)
                .join(""),
            ) === normalized
          )
            return recent.at(-1)?.choice;
        }
      },
    });
  }

  function observe(event: OpenAiEvent) {
    if (
      event.type === "session.input_transcript.delta" &&
      typeof event.event_id === "string" &&
      typeof event.delta === "string" &&
      typeof event.end_ms === "number" &&
      Number.isFinite(event.end_ms) &&
      !event.client_event_id &&
      !fragments.some(({ id }) => id === event.event_id)
    ) {
      fragments.push({
        id: event.event_id,
        delta: event.delta,
        endMs: event.end_ms,
        at: Date.now(),
      });
      fragments.sort((a, b) => a.endMs - b.endMs);
      if (fragments.length > 48) fragments.shift();
    }
    if (event.type !== "decision.event") return;
    const decision = decisions.safeParse(event).data;
    if (!decision) return;
    const source = fragments.find(({ id }) => id === decision.source_event_id);
    if (source && source.choice === undefined)
      source.choice = decision.event.decision.answers[0]?.choice;
  }

  async function textFor(requestEpoch: number, signal: AbortSignal) {
    if (requestEpoch !== epoch || !latest || signal.aborted) return;
    if (latest.text === undefined) {
      await new Promise<void>((resolve) => {
        function finish() {
          firstFinal.removeEventListener("change", finish);
          signal.removeEventListener("abort", finish);
          resolve();
        }
        firstFinal.addEventListener("change", finish, { once: true });
        signal.addEventListener("abort", finish, { once: true });
      });
    }
    if (
      !signal.aborted &&
      requestEpoch === epoch &&
      latest?.endedAt !== undefined &&
      Date.now() - latest.endedAt < LIVE_TURN_MAX_AGE_MS
    )
      return latest.text;
  }

  return { asr, observe, cancel, epoch: () => epoch, textFor };
}

export function reconcileLiveIntent(
  verified: LiveIntent,
  advisory?: LiveIntent,
): LiveIntent {
  if (advisory && advisory !== "unclear" && advisory !== verified)
    return "unclear";
  return verified;
}
