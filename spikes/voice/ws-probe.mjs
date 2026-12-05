import { setTimeout as sleep } from 'node:timers/promises';
import { agentName, api, credits, findAgent } from './api.mjs';

import { makeClip } from './clip.mjs';

const audioEnabled = process.argv.includes('--audio');
const name = agentName + (process.argv.includes('--custom') ? '-custom' : '');
await credits();
const id = await findAgent(name);
if (!id) throw new Error('Missing agent ' + name);
const { signed_url } = await api('convai/conversation/get-signed-url?agent_id=' + encodeURIComponent(id));
const socket = new WebSocket(signed_url);
const start = performance.now();
let baseline = start;
let phase = 'connect';
let metadata;
let completed = false;
let reply = false;
let lastAudio = 0;
let fatal;
let ended = false;
let closeCode;
const elapsed = () => Math.round(performance.now() - start);
function log(kind, details = '') {
  console.log(elapsed(), phase, Math.round(performance.now() - baseline), kind, details);
}
function begin(label) { phase = label; baseline = performance.now(); log('send'); }
function send(body) { socket.send(JSON.stringify(body)); }
function stop() {
  if (socket.readyState < WebSocket.CLOSING) socket.close(1000, 'spike complete');
}
const deadline = setTimeout(stop, 27000);
socket.onclose = ({ code, reason }) => { ended = true; closeCode = code; log('close', { code, reason }); };
socket.onerror = () => { fatal = new Error('WebSocket transport error'); };
socket.onopen = () => send({ type: 'conversation_initiation_client_data',
  conversation_config_override: { agent: { first_message: '' } } });
socket.onmessage = ({ data }) => {
  const e = JSON.parse(data);
  const payload = e[e.type + '_event'];
  switch (e.type) {
    case 'conversation_initiation_metadata':
      metadata = payload;
      log(e.type, [metadata.conversation_id, metadata.user_input_audio_format, metadata.agent_output_audio_format]);
      break;
    case 'ping':
      log(e.type); send({ type: 'pong', event_id: payload.event_id }); break;
    case 'audio':
      lastAudio = performance.now(); log(e.type, payload.event_id); break;
    case 'client_tool_call': {
      const t = e.client_tool_call;
      const valid = t.tool_name === 'vehicle_action' && ['flash_lights', 'honk'].includes(t.parameters?.action);
      log(e.type, [t.tool_name, t.parameters, valid]);
      send({ type: 'client_tool_result', tool_call_id: t.tool_call_id,
        result: valid ? 'Simulation completed.' : 'Unknown tool or action.', is_error: !valid });
      break;
    }
    default:
      log(e.type, JSON.stringify(payload ?? e.user_transcription_event ?? e));
      if (e.type === 'agent_response') reply = true;
      if (e.type === 'agent_response_complete') completed = true;
      if (e.type === 'client_error') fatal = new Error('Provider client_error');
  }
};
async function waitFor(test, timeout) {
  const until = performance.now() + timeout;
  while (!test() && !ended && !fatal && performance.now() < until) await sleep(20);
  if (fatal) throw fatal;
  return Boolean(test());
}
function resetTurn() { completed = false; reply = false; lastAudio = 0; }
async function waitReply() {
  // Older deployments can omit the optional completion event.
  return waitFor(() => completed || (reply && lastAudio && performance.now() - lastAudio > 600), 6500);
}

async function streamClip({ pcm, rate }) {
  resetTurn();
  begin('speech');
  const bytesPerSecond = rate * 2;
  const frame = Math.round(rate * 0.02) * 2;
  for (let i = 0; i < pcm.length && !ended; i += frame) {
    const chunk = pcm.subarray(i, i + frame);
    send({ user_audio_chunk: chunk.toString('base64') });
    const target = baseline + 1000 * (i + chunk.length) / bytesPerSecond;
    await sleep(Math.max(0, target - performance.now()));
  }
  log('end_of_clip', { durationMs: Math.round(1000 * pcm.length / bytesPerSecond) });
  const silence = Buffer.alloc(frame).toString('base64');
  for (let i = 0; i < 250 && !ended && !completed; i++) {
    send({ user_audio_chunk: silence }); await sleep(20);
  }
  await waitReply();
}

try {
  if (!await waitFor(() => metadata, 5000)) throw new Error('No conversation metadata');
  const clip = audioEnabled ? await makeClip(metadata.user_input_audio_format) : null;
  begin('context');
  send({ type: 'contextual_update', text: 'The caller’s favorite cookie is oatmeal raisin. A simulated pedestrian is 14 m behind-left. Keep these observations for later.' });
  await sleep(800);
  resetTurn();
  begin('text');
  send({ type: 'user_message', text: 'I really want some cookies. Which kind is my favorite?' });
  if (!await waitReply()) log('no_complete_reply_in_window');
  if (clip && !ended) {
    // Let the earlier audio play out on the server before timing the next turn.
    await sleep(600);
    await streamClip(clip);
  }
  if (!ended) {
    begin('goodbye');
    send({ type: 'user_message', text: 'I am at the elevator now. Goodbye! Please end our call.' });
    await waitFor(() => ended, 4500);
  }
} finally {
  stop();
  await waitFor(() => ended, 1500).catch(() => {});
  clearTimeout(deadline);
  await credits();
}
if (closeCode !== 1000) throw new Error('Unexpected WebSocket close ' + closeCode);
if (metadata?.conversation_id) {
  // Analysis and account-level metering can settle after the socket has closed.
  for (let attempt = 0; attempt < 4; attempt++) {
    const call = await api('convai/conversations/' + encodeURIComponent(metadata.conversation_id));
    if (call.status === 'done' || call.status === 'failed' || attempt === 3) {
      console.log('conversation', {
        status: call.status, seconds: call.metadata?.call_duration_secs, credits: call.metadata?.cost,
        termination: call.metadata?.termination_reason, summary: call.analysis?.transcript_summary,
      });
      break;
    }
    await sleep(1000);
  }
}
