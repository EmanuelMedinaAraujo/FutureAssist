import { readFileSync } from "node:fs";

const frameSamples = 320;
export const frameMs = 20;
export const silence = Buffer.alloc(frameSamples * 2);

export function audioFor(item) {
  const wav = readFileSync(
    new URL(`./fixtures/s2s/${item.file ?? item.id}.wav`, import.meta.url),
  );
  let format;
  let pcm;
  for (let offset = 12; offset + 8 <= wav.length; ) {
    const tag = wav.toString("ascii", offset, offset + 4);
    const length = wav.readUInt32LE(offset + 4);
    const chunk = wav.subarray(offset + 8, offset + 8 + length);
    if (tag === "fmt ") format = chunk;
    if (tag === "data") pcm = chunk;
    offset += 8 + length + (length % 2);
  }
  if (
    !pcm?.length ||
    format?.readUInt16LE(0) !== 1 ||
    format.readUInt16LE(2) !== 1 ||
    format.readUInt32LE(4) !== 16000 ||
    format.readUInt16LE(14) !== 16
  )
    throw Error(`Invalid mono PCM16 fixture: ${item.id}`);
  const count = pcm.length / 2;
  const speed = item.fastQuiet ? 1.25 : 1;
  const gain = item.fastQuiet ? 0.25 : 1;
  const length = Math.floor(count / speed);
  const padded = Buffer.alloc(
    Math.ceil(length / frameSamples) * silence.length,
  );
  const noise = new Float64Array(length);
  let seed = 42;
  let filtered = 0;
  let noiseEnergy = 0;
  let speechEnergy = 0;
  for (let i = 0; i < length && item.snrDb != null; i++) {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    filtered = 0.94 * filtered + (seed / 2 ** 31 - 1);
    noise[i] = filtered + Math.sin((i * 2 * Math.PI * 120) / 16000);
    noiseEnergy += noise[i] ** 2;
    speechEnergy += pcm.readInt16LE(i * 2) ** 2;
  }
  const scale = noiseEnergy
    ? Math.sqrt(speechEnergy / noiseEnergy / 10 ** (item.snrDb / 10))
    : 0;
  for (let i = 0; i < length; i++) {
    const pos = i * speed;
    const left = Math.floor(pos);
    const first = pcm.readInt16LE(left * 2);
    const second = pcm.readInt16LE(Math.min(left + 1, count - 1) * 2);
    const sample =
      gain * (first + (second - first) * (pos - left)) + scale * noise[i];
    padded.writeInt16LE(
      Math.round(Math.max(-32768, Math.min(32767, sample))),
      i * 2,
    );
  }
  const frames = [];
  for (let offset = 0; offset < padded.length; offset += silence.length)
    frames.push(padded.subarray(offset, offset + silence.length));
  return { frames, durationMs: length / 16 };
}

export function wer(reference, actual) {
  const words = (value) =>
    value
      .toLowerCase()
      .replace(/['’]/gu, "")
      .match(/[\p{L}\p{N}]+/gu) ?? [];
  const expected = words(reference);
  const observed = words(actual);
  let previous = observed.map((_, i) => i + 1);
  previous.unshift(0);
  for (const [i, word] of expected.entries()) {
    const current = [i + 1];
    for (const [j, heard] of observed.entries())
      current.push(
        Math.min(
          current[j] + 1,
          previous[j + 1] + 1,
          previous[j] + Number(word !== heard),
        ),
      );
    previous = current;
  }
  return previous.at(-1) / expected.length;
}
