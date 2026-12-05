import { setTimeout as sleep } from 'node:timers/promises';
import { api, credits } from './api.mjs';
import { makeClip } from './clip.mjs';

await credits();
const { pcm, rate } = await makeClip('pcm_16000');
const { token } = await api('single-use-token/realtime_scribe', 'POST');
const url = new URL('wss://api.elevenlabs.io/v1/speech-to-text/realtime');
url.search = new URLSearchParams({ model_id: 'scribe_v2_realtime', audio_format: 'pcm_16000',
  language_code: 'en', commit_strategy: 'manual', token });
// Keep the signed address entirely in memory.
const ws = new WebSocket(url);
let start;
let ready = false;
let final = false;
let failure;
ws.onerror = () => { failure = new Error('Scribe transport error'); };
ws.onclose = ({ code }) => { if (!final) failure = new Error('Early Scribe close ' + code); };
ws.onmessage = ({ data }) => {
  const event = JSON.parse(data);
  console.log(Math.round(start ? performance.now() - start : 0), event.message_type, event.text ?? '');
  if (event.message_type === 'session_started') ready = true;
  if (event.message_type === 'committed_transcript') final = true;
  if (event.message_type.includes('error')) failure = new Error('Scribe ' + event.message_type);
};
async function waitFor(test) {
  const until = performance.now() + 5000;
  while (!test() && !failure && performance.now() < until) await sleep(10);
  if (failure) throw failure;
  if (!test()) throw new Error('Scribe timed out');
}
try {
  await waitFor(() => ready);
  start = performance.now();
  const frame = rate * 2 / 10;
  for (let offset = 0; offset < pcm.length; offset += frame) {
    const data = pcm.subarray(offset, offset + frame);
    ws.send(JSON.stringify({ message_type: 'input_audio_chunk', audio_base_64: data.toString('base64'),
      sample_rate: rate, commit: false }));
    await sleep(Math.max(0, start + (offset + data.length) * 500 / rate - performance.now()));
  }
  console.log(Math.round(performance.now() - start), 'end_of_clip_and_manual_commit');
  ws.send(JSON.stringify({ message_type: 'input_audio_chunk', audio_base_64: Buffer.alloc(frame).toString('base64'),
    sample_rate: rate, commit: true }));
  await waitFor(() => final);
} finally {
  ws.close();
  await credits();
}
