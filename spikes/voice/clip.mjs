import { request } from './api.mjs';

export async function makeClip(format, text = 'Hey, I really want some cookies.') {
  if (!/^pcm_(16000|22050|24000|44100|48000)$/.test(format)) throw new Error('Unsupported input format ' + format);
  const rate = Number(format.slice(4));
  const result = await request('text-to-speech/21m00Tcm4TlvDq8ikWAM?output_format=' + format, 'POST', {
    text, model_id: 'eleven_flash_v2_5',
  });
  const raw = Buffer.from(await result.arrayBuffer());
  if (raw.toString('ascii', 0, 4) === 'RIFF' || !raw.length || raw.length % 2) throw new Error('Expected raw PCM16');
  // Drop only trailing near-silence. Record the end of the transmitted clip separately from VAD.
  let end = raw.length;
  while (end > 0 && Math.abs(raw.readInt16LE(end - 2)) < 160) end -= 2;
  if (!end) throw new Error('TTS yielded silence');
  return { pcm: raw.subarray(0, end), rate };
}
