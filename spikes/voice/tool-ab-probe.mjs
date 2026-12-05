import { readFileSync } from 'node:fs';
import { setTimeout as sleep } from 'node:timers/promises';
import { isDeepStrictEqual } from 'node:util';
import { api, findAgent } from './api.mjs';
import { makeClip } from './clip.mjs';

const miniName = 'night-companion';
const maxName = 'night-companion-max-test';
const miniModel = 'eleven_realtime_v1_mini';
const maxModel = 'eleven_realtime_v1_max';
const inputFormat = 'pcm_16000';
const sessionLimitMs = 25_000;
const requests = [
  { text: 'Mara, please flash my lights.', action: 'flash_lights' },
  { text: 'Can you honk the horn?', action: 'honk' },
];
const dynamicVariables = JSON.parse(readFileSync(
  new URL('../../apps/server/src/demo-profile.json', import.meta.url), 'utf8',
));

async function characterCount() {
  const { character_count } = await api('user/subscription');
  if (!Number.isFinite(character_count)) throw new Error('Missing subscription character_count');
  return character_count;
}

async function agents() {
  const miniId = await findAgent(miniName);
  if (!miniId) throw new Error(`Missing agent ${miniName}`);
  const miniPath = `convai/agents/${encodeURIComponent(miniId)}`;
  const { conversation_config: mini } = await api(miniPath);
  if (mini.realtime_model !== miniModel || mini.agent.first_message !== '') {
    throw new Error('Expected the deployed agent to use Mini with an empty first message');
  }

  const maxId = await findAgent(maxName) ??
    (await api(`${miniPath}/duplicate`, 'POST', { name: maxName })).agent_id;
  const maxPath = `convai/agents/${encodeURIComponent(maxId)}`;
  await api(maxPath, 'PATCH', { conversation_config: { realtime_model: maxModel } });
  const { conversation_config: max } = await api(maxPath);
  if (max.realtime_model !== maxModel ||
      !isDeepStrictEqual({ ...mini, realtime_model: maxModel }, max)) {
    throw new Error('Max readback differs from Mini beyond the realtime model');
  }
  console.log('Agents', { [miniName]: miniId, [maxName]: maxId });
  return [{ id: miniId, model: miniModel }, { id: maxId, model: maxModel }];
}

async function runSession({ id, model }, clips, conversations) {
  const query = new URLSearchParams({ agent_id: id, include_conversation_id: 'true' });
  const { signed_url } = await api(`convai/conversation/get-signed-url?${query}`);
  if (!signed_url) throw new Error('Missing signed WebSocket URL');
  const socket = new WebSocket(signed_url);
  const started = performance.now();
  const deadline = setTimeout(() => {
    if (socket.readyState < WebSocket.CLOSING) socket.close(1000, 'probe deadline');
  }, sessionLimitMs);
  let metadata;
  let current;
  let ended;
  let fatal;
  const turns = [];
  const send = (message) => socket.send(JSON.stringify(message));

  socket.onopen = () => send({
    type: 'conversation_initiation_client_data',
    dynamic_variables: dynamicVariables,
  });
  socket.onerror = () => { fatal = new Error('WebSocket transport error'); };
  socket.onclose = ({ code }) => { ended = code; };
  socket.onmessage = ({ data }) => {
    const now = performance.now();
    const event = JSON.parse(data);
    switch (event.type) {
      case 'conversation_initiation_metadata':
        metadata = event.conversation_initiation_metadata_event;
        if (metadata.conversation_id) conversations.add(metadata.conversation_id);
        break;
      case 'ping':
        send({ type: 'pong', event_id: event.ping_event.event_id });
        break;
      case 'user_transcript':
        current?.transcripts.push({ at: now, text: event.user_transcription_event.user_transcript });
        break;
      case 'audio':
        if (current) {
          current.firstAudio ??= now;
          if (current.transcripts.length) current.firstAudioAfterTranscript ??= now;
          current.lastActivity = now;
        }
        break;
      case 'agent_response':
        if (current) {
          current.replies.push(event.agent_response_event.agent_response);
          current.lastActivity = now;
        }
        break;
      case 'agent_response_correction': {
        const { original_agent_response, corrected_agent_response } = event.agent_response_correction_event;
        const index = current?.replies.lastIndexOf(original_agent_response) ?? -1;
        if (index >= 0) current.replies[index] = corrected_agent_response;
        break;
      }
      case 'agent_response_complete':
        if (current) current.complete = true;
        break;
      case 'client_tool_call': {
        const { tool_name, tool_call_id, parameters } = event.client_tool_call;
        const valid = /^(nc_)?vehicle_action$/.test(tool_name) &&
          parameters?.action === current?.action && Object.keys(parameters ?? {}).length === 1;
        current?.tools.push({ at: now, name: tool_name, args: parameters, valid });
        if (current) current.lastActivity = now;
        send({
          type: 'client_tool_result',
          tool_call_id,
          result: JSON.stringify({ status: valid ? 'done' : 'denied', action: parameters?.action }),
          is_error: !valid,
        });
        break;
      }
      case 'client_error':
        fatal = new Error('ElevenLabs sent client_error');
        break;
    }
  };

  try {
    const handshakeDeadline = started + 4500;
    while (!metadata && !ended && !fatal && performance.now() < handshakeDeadline) await sleep(20);
    if (fatal) throw fatal;
    if (metadata?.user_input_audio_format !== inputFormat) {
      throw new Error('Session did not negotiate the shared PCM input format');
    }

    for (const [index, { pcm, rate }] of clips.entries()) {
      const start = performance.now();
      current = {
        ...requests[index], end: start + pcm.length * 1000 / (2 * rate),
        transcripts: [], tools: [], replies: [], lastActivity: start,
      };
      turns.push(current);
      const frameSize = (rate / 50) * 2;
      const silence = Buffer.alloc(frameSize);
      const replyDeadline = current.end + 7500;
      for (let frame = 0; !fatal && !ended && socket.readyState === WebSocket.OPEN; frame++) {
        const now = performance.now();
        const quiet = now - current.lastActivity;
        if (now >= replyDeadline || (current.replies.length && current.firstAudio &&
            current.transcripts.length && quiet >= (current.complete ? 850 : 1300))) break;
        const offset = frame * frameSize;
        const audio = offset < pcm.length ? pcm.subarray(offset, offset + frameSize) : silence;
        send({ user_audio_chunk: audio.toString('base64') });
        await sleep(Math.max(0, start + (frame + 1) * 20 - performance.now()));
      }
      if (fatal) throw fatal;
      if (socket.readyState !== WebSocket.OPEN) throw new Error('WebSocket closed before both turns finished');
      if (index + 1 < clips.length) await sleep(350);
    }
  } finally {
    if (socket.readyState < WebSocket.CLOSING) socket.close(1000, 'probe complete');
    clearTimeout(deadline);
    const closeDeadline = performance.now() + 1200;
    while (!ended && performance.now() < closeDeadline) await sleep(20);
    console.log(JSON.stringify({
      model,
      conversationId: metadata?.conversation_id,
      sessionMs: Math.round(performance.now() - started),
      closeCode: ended,
      turns: turns.map(({ text, end, transcripts, firstAudio, firstAudioAfterTranscript, tools, replies }) => ({
        text,
        transcripts: transcripts.map(({ at, text }) => ({ ms: Math.round(at - end), text })),
        firstAudioMs: firstAudio === undefined ? null : Math.round(firstAudio - end),
        firstAudioAfterTranscriptMs: firstAudioAfterTranscript === undefined
          ? null : Math.round(firstAudioAfterTranscript - end),
        toolCalls: tools.map(({ at, ...tool }) => ({ ms: Math.round(at - end), ...tool })),
        replies: replies.filter(Boolean),
      })),
    }, null, 2));
  }
  if (ended !== 1000) throw new Error('Session did not close normally');
}

async function recordedUsage(id) {
  for (let attempt = 0; attempt < 5; attempt++) {
    const call = await api(`convai/conversations/${encodeURIComponent(id)}`);
    if (call.status === 'done' || call.status === 'failed' || attempt === 4) {
      console.log('Conversation billing', {
        id, status: call.status, seconds: call.metadata?.call_duration_secs, credits: call.metadata?.cost,
      });
      break;
    }
    await sleep(1000);
  }
}

const before = await characterCount();
console.log('Subscription before', before);
const conversations = new Set();
try {
  const pair = await agents();
  const clips = [];
  for (const { text } of requests) clips.push(await makeClip(inputFormat, text));
  for (const agent of pair) await runSession(agent, clips, conversations);
} finally {
  try {
    for (const id of conversations) await recordedUsage(id);
    if (conversations.size) await sleep(1500);
  } finally {
    const after = await characterCount();
    console.log('Subscription after', after, 'delta', after - before);
  }
}
