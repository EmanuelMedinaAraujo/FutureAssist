import { spawn } from "node:child_process";
import { z } from "zod";

export interface BriefingAudio {
  blob: Blob;
  fileName: string;
}

export type MakeBriefing = (
  text: string,
  signal: AbortSignal,
) => Promise<BriefingAudio>;

const responseSchema = z.object({
  candidates: z.array(
    z.object({
      content: z.object({
        parts: z.array(
          z.object({
            inlineData: z
              .object({ data: z.string(), mimeType: z.string() })
              .optional(),
          }),
        ),
      }),
    }),
  ),
});

function wave(pcm: Buffer, sampleRate: number) {
  const header = Buffer.alloc(44);
  header.write("RIFF");
  header.writeUInt32LE(pcm.length + 36, 4);
  header.write("WAVEfmt ", 8);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(1, 22);
  header.writeUInt32LE(sampleRate, 24);
  header.writeUInt32LE(sampleRate * 2, 28);
  header.writeUInt16LE(2, 32);
  header.writeUInt16LE(16, 34);
  header.write("data", 36);
  header.writeUInt32LE(pcm.length, 40);
  return Buffer.concat([header, pcm]);
}

function encodeOpus(wav: Buffer, signal: AbortSignal) {
  return new Promise<Buffer>((resolve, reject) => {
    const encoder = spawn("opusenc", ["--quiet", "-", "-"], {
      signal: AbortSignal.any([signal, AbortSignal.timeout(3000)]),
      stdio: ["pipe", "pipe", "ignore"],
    });
    const chunks: Buffer[] = [];
    encoder.stdin.on("error", reject);
    encoder.stdout.on("data", (chunk: Buffer) => chunks.push(chunk));
    encoder.on("error", reject);
    encoder.on("close", (code) => {
      const output = Buffer.concat(chunks);
      if (code === 0 && output.length > 0) resolve(output);
      else reject(new Error("Opus encoding failed"));
    });
    encoder.stdin.end(wav);
  });
}

export function createGeminiBriefing(
  key: string,
  request: typeof fetch = fetch,
): MakeBriefing {
  return async (text, signal) => {
    const response = await request(
      "https://generativelanguage.googleapis.com/v1beta/models/gemini-3.8-flash-tts:generateContent",
      {
        method: "POST",
        headers: { "x-goog-api-key": key, "Content-Type": "application/json" },
        redirect: "error",
        signal: AbortSignal.any([signal, AbortSignal.timeout(10_000)]),
        body: JSON.stringify({
          contents: [
            {
              parts: [
                {
                  text: `Read this short briefing aloud in a calm voice: ${text}`,
                },
              ],
            },
          ],
          generationConfig: {
            responseModalities: ["AUDIO"],
            speechConfig: {
              voiceConfig: { prebuiltVoiceConfig: { voiceName: "Kore" } },
            },
          },
        }),
      },
    );
    if (!response.ok) {
      await response.body?.cancel();
      throw new Error(`Gemini TTS HTTP ${response.status}`);
    }
    const result = responseSchema.parse(await response.json());
    const audio =
      result.candidates[0]?.content.parts.flatMap(({ inlineData }) =>
        inlineData ? [inlineData] : [],
      ) ?? [];
    const sampleRate = Number(
      /rate=(\d+)/u.exec(audio[0]?.mimeType ?? "")?.[1] ?? 24000,
    );
    const pcm = Buffer.concat(
      audio.map(({ data }) => Buffer.from(data, "base64")),
    );
    if (
      pcm.length === 0 ||
      pcm.length % 2 !== 0 ||
      sampleRate < 8000 ||
      sampleRate > 48000 ||
      pcm.length > sampleRate * 2 * 30
    ) {
      throw new Error("Gemini TTS did not return short PCM audio");
    }
    const wav = wave(pcm, sampleRate);
    try {
      const opus = await encodeOpus(wav, signal);
      return {
        blob: new Blob([new Uint8Array(opus)], { type: "audio/ogg" }),
        fileName: "briefing.ogg",
      };
    } catch {
      signal.throwIfAborted();
      return {
        blob: new Blob([new Uint8Array(wav)], { type: "audio/wav" }),
        fileName: "briefing.wav",
      };
    }
  };
}
