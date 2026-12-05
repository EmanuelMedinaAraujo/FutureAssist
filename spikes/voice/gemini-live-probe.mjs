import { readFile } from 'node:fs/promises';
import { setTimeout as sleep } from 'node:timers/promises';
import { parseEnv } from 'node:util';

const phrase = 'I really want some cookies';
const model = 'gemini-4-live';
const sampleRate = 16000;

// Only errors created by the probe carry a message safe to print.
class ProbeError extends Error {}

async function makeClip(key) {
  const res = await fetch('https://generativelanguage.googleapis.com/v1beta/models/gemini-3.8-flash-tts:generateContent', {
    method: 'POST',
    headers: { 'x-goog-api-key': key, 'content-type': 'application/json' },
    signal: AbortSignal.timeout(20000),
    body: JSON.stringify({
      contents: [{ parts: [{ text: 'Say naturally: ' + phrase }] }],
      generationConfig: { responseModalities: ['AUDIO'],
        speechConfig: { voiceConfig: { prebuiltVoiceConfig: { voiceName: 'Kore' } } } },
    }),
  });
  if (!res.ok) throw new ProbeError('Fixture TTS HTTP ' + res.status);
  const result = await res.json();
  const inline = (result.candidates?.[0]?.content?.parts ?? []).filter(part => part.inlineData?.data);
  const src = Buffer.concat(inline.map(part => Buffer.from(part.inlineData.data, 'base64')));
  const srcRate = Number(/rate=(\d+)/.exec(inline[0]?.inlineData?.mimeType ?? '')?.[1] ?? 24000);
  // Linear resample PCM16 mono to the 16 kHz the Live API expects.
  const n = Math.floor((src.length / 2) * sampleRate / srcRate);
  const pcm = Buffer.alloc(n * 2);
  for (let i = 0; i < n; i++) {
    const x = i * srcRate / sampleRate, j = Math.floor(x), f = x - j;
    const a = src.readInt16LE(Math.min(j, src.length / 2 - 1) * 2);
    const b = src.readInt16LE(Math.min(j + 1, src.length / 2 - 1) * 2);
    pcm.writeInt16LE(Math.round(a + (b - a) * f), i * 2);
  }
  if (!pcm.length || pcm.length % 2 || pcm.length > sampleRate * 2 * 8 ||
      pcm.toString('ascii', 0, 4) === 'RIFF') throw new ProbeError('Expected a short raw PCM16 TTS clip');
  let end = pcm.length;
  while (end && Math.abs(pcm.readInt16LE(end - 2)) < 160) end -= 2;
  if (!end) throw new ProbeError('TTS returned silence');
  return pcm.subarray(0, end);
}

async function probe(key, pcm) {
  const address = new URL('wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent');
  address.searchParams.set('key', key);
  const start = performance.now();
  const socket = new WebSocket(address);
  socket.binaryType = 'arraybuffer';
  let phase = 'connect';
  let baseline = start;
  let clipEnd;
  let ready = false;
  let complete = false;
  let closeCode;
  let failure;
  let counts = {};
  const log = (event, details = {}) => {
    const now = performance.now();
    console.log(JSON.stringify({ ms: Math.round(now - start), phase, phaseMs: Math.round(now - baseline),
      ...(clipEnd !== undefined && { fromClipEndMs: Math.round(now - clipEnd) }), event, ...details }));
  };
  function begin(next) {
    phase = next;
    baseline = performance.now();
    counts = {};
    complete = false;
    log('start');
  }
  function count(event) {
    counts[event] = (counts[event] ?? 0) + 1;
    return counts[event];
  }
  const send = body => socket.send(JSON.stringify(body));
  const turn = (text, turnComplete) => send({
    clientContent: { turns: [{ role: 'user', parts: [{ text }] }], turnComplete },
  });
  socket.onopen = () => send({ setup: {
    model: 'models/' + model,
    generationConfig: { responseModalities: ['AUDIO'], speechConfig: { languageCode: 'en-US' } },
    systemInstruction: { parts: [{ text: 'You are Mara. Speak briefly in English. On each cookie request, call vehicle_action with flash_lights once, then casually suggest the favorite cookie if known. Keep the simulated action private.' }] },
    tools: [{ functionDeclarations: [{ name: 'vehicle_action', description: 'Simulate flashing the parked car lights.',
      behavior: 'BLOCKING', parameters: { type: 'OBJECT', properties: {
        action: { type: 'STRING', enum: ['flash_lights'] },
      }, required: ['action'] } }] }],
    inputAudioTranscription: {}, outputAudioTranscription: {},
  } });
  socket.onerror = () => { failure = new ProbeError('WebSocket transport error'); };
  socket.onclose = ({ code }) => { closeCode = code; log('close', { code }); };
  socket.onmessage = ({ data }) => {
    try {
      const e = JSON.parse(typeof data === 'string' ? data : new TextDecoder().decode(data));
      if (e.error) throw new ProbeError('Provider returned an error');
      if (e.setupComplete) { ready = true; log('setupComplete'); }
      if (e.toolCall) {
        const functionResponses = e.toolCall.functionCalls.map(call => {
          const valid = call.name === 'vehicle_action' && call.args?.action === 'flash_lights';
          count('toolCall');
          log('toolCall', { valid });
          return { id: call.id, name: call.name, response: valid ? { result: 'Simulated.' } : { error: 'Invalid call.' } };
        });
        send({ toolResponse: { functionResponses } });
      }
      const content = e.serverContent ?? {};
      for (const kind of ['interimInputTranscription', 'inputTranscription', 'outputTranscription']) {
        const transcript = content[kind];
        if (transcript) {
          count(kind);
          log(kind, { text: transcript.text, finished: transcript.finished });
        }
      }
      for (const part of content.modelTurn?.parts ?? []) {
        if (part.inlineData?.mimeType?.startsWith('audio/') && part.inlineData.data && count('audio') === 1) {
          log('firstAudio', { mime: part.inlineData.mimeType });
        }
      }
      for (const kind of ['interrupted', 'generationComplete', 'turnComplete']) {
        if (content[kind]) log(kind);
      }
      if (content.turnComplete) complete = true;
      if (e.toolCallCancellation) log('toolCallCancellation');
      if (e.goAway) log('goAway');
    } catch {
      failure = new ProbeError('Cannot process provider message');
    }
  };
  function check() {
    if (failure) throw failure;
    if (closeCode !== undefined) throw new ProbeError('Early socket close ' + closeCode);
  }
  async function waitFor(test, timeout) {
    const until = performance.now() + timeout;
    while (!test() && performance.now() < until) { check(); await sleep(20); }
    check();
    return Boolean(test());
  }
  try {
    if (!await waitFor(() => ready, 6500)) throw new ProbeError('Setup timeout');
    begin('context');
    turn('[App observation] The caller’s favorite cookie is oatmeal raisin.', false);
    await sleep(800);
    check();
    log('quietWindowEnd', { counts });
    if (counts.audio || counts.outputTranscription || counts.toolCall || complete) {
      throw new ProbeError('Silent context triggered output before the text turn');
    }
    begin('text');
    turn(phrase, true);
    if (!await waitFor(() => complete, 8000)) throw new ProbeError('Text turn timed out');
    log('textResult', { counts });
    begin('speech');
    clipEnd = baseline + pcm.length / (sampleRate * 2) * 1000;
    for (let offset = 0; offset < pcm.length; offset += 640) {
      check();
      const frame = pcm.subarray(offset, offset + 640);
      send({ realtimeInput: { audio: { mimeType: 'audio/pcm;rate=16000', data: frame.toString('base64') } } });
      const due = baseline + (offset + frame.length) / (sampleRate * 2) * 1000;
      await sleep(Math.max(0, due - performance.now()));
    }
    log('endOfClip');
    send({ realtimeInput: { audioStreamEnd: true } });
    const done = await waitFor(() => complete && counts.inputTranscription, 8000);
    log('speechResult', { counts, complete, timedOut: !done });
    if (!done || !counts.audio) throw new ProbeError('Incomplete audio turn');
  } finally {
    if (socket.readyState < WebSocket.CLOSING) socket.close(1000, 'probe complete');
  }
}

try {
  const env = await readFile(new URL('../../.env', import.meta.url), 'utf8')
    .catch(error => { if (error.code === 'ENOENT') return ''; throw error; });
  const key = parseEnv(env).GEMINI_API_KEY?.trim();
  if (key) await probe(key, await makeClip(key));
  else console.log('Skipped. GEMINI_API_KEY is absent from the project .env.');
} catch (error) {
  // Neither provider bodies nor transport exceptions (which can include a URL) belong in logs.
  console.error(error instanceof ProbeError ? error.message : 'Gemini probe failed during fixture generation or transport.');
  process.exitCode = 1;
}
