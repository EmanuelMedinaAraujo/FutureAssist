# Night Companion voice spike

This is the historical ElevenLabs comparison. The submission defaults to Gemini Live. [Gemini integration](gemini-live-spike.md)

**Use Eleven Realtime v1 Mini for the conversation and the final microphone transcript for the server-side phrase matcher.** Mini delivered the correct phrase 638 ms after the end of speech and the first reply audio packet 1 ms later. This single turn met the prototype’s sub-second packet-arrival target. The browser, speaker playback, background noise and network jitter still need testing. For proactive warnings, include the observation in the turn that requests speech. Mini accepted an earlier context update and then gave a wrong first answer about it.

**Keep parallel Scribe optional for the demo.** Neither agent sent a partial for this short phrase. Standalone Scribe committed the correct phrase 175 ms after an explicit commit but also sent no partial in that clip. Use a second stream if the product needs detection during a longer utterance or a deadline tighter than the agent’s end-of-turn transcript. Qualify that path with continuous speech and automatic turn detection first. In both paths, feed only microphone-derived user text to the matcher. Mini repeated the code phrase aloud and omitted the tool on the repeated spoken request. Agent speech, injected warnings and tool results must never trigger the matcher. Let the server own and deduplicate the simulated action.

## Capability matrix

“Probe” means observed in this workspace on 2026-12-05 over the signed ElevenAgents WebSocket. The OpenAI column is documentation only. “Partial” identifies an application step or a delivery limitation.

| Feature | Eleven Realtime v1 Mini | ElevenLabs Custom cascade | OpenAI Realtime |
|---|---|---|---|
| Speech in → speech out | Yes, probe, 639 ms to first audio after speech | Yes, probe, 2,147 ms including a tool call | Yes, [GA speech-to-speech model][oa-model] |
| Client-side function tools | Yes, probe, valid flash request on typed turn only | Yes, probe, valid flash requests on typed and spoken turns | Yes, [function call and result][oa-flow] |
| Background context, no immediate reply | Yes, probe, quiet for 800 ms and update in call record. Recall inconsistent | Yes, probe, quiet for 801 ms and recalled the supplied cookie | Yes, [insert a message item without requesting a response][oa-flow] |
| Inject text to make the agent speak | Yes, probe, typed turn produced audio | Yes, probe, typed turn produced audio | Yes, [insert a message then request audio][oa-flow] |
| Tentative user transcript while talking | Partial, event selectable, zero received in probe | Partial, zero received even with Scribe ASR in probe | Partial, [transcription deltas][oa-events] depend on ASR and commit timing |
| Final user transcript during call | Yes, probe, 638 ms after speech | Yes, probe, 1,319 ms after speech | Yes, [completed event, asynchronous to reply][oa-events] |
| Agent response text | Yes, probe, also received correction | Yes, probe, also received correction | Yes, [output audio transcript delta/done][oa-events] |
| Interruption / barge-in | Yes, probe, interruption 445 ms into user speech | Yes, probe, interruption 429 ms into user speech | Yes, [VAD and interruption][oa-vad] |
| Per-session system prompt and first message | Yes, [enable overrides][overrides]. Empty greeting override accepted in probe | Yes, [same options][overrides]. Empty greeting override accepted in probe | Partial, [session instructions and initial response][oa-flow]. App supplies the greeting |
| Variables in prompt and greeting | Yes, [template variables][variables], documented | Yes, [template variables][variables], documented | Partial, render variables in the app and send [session instructions][oa-secret] |
| Model-directed end of call | Yes, probe, recorded end_call was termination reason | Yes, probe, same termination reason | Partial, [register an end_call function][oa-flow] and close the connection in the app |
| Hosted post-call analysis summary | Yes, probe, conversation GET returned completed analysis | Yes, probe, conversation GET returned completed analysis | No ElevenAgents-style managed summary in the [Realtime call API][oa-flow]. Persist transcripts and generate a summary in the app |
| Browser WebRTC / WebSocket | Yes, [SDK][sdk]. Token minted, WebSocket connected in probe | Yes, [same SDK][sdk]. WebSocket connected in probe | Yes, [WebRTC signaling][oa-rtc] and [WebSocket][oa-ws] |

## Measurements and evidence

Node 26.14.0, one audio-input turn per agent. Each call started with an empty first message. The probe sent silent context about a pedestrian and a favorite cookie, then injected “I really want some cookies. Which kind is my favorite?” For the audio turn, ElevenLabs Flash synthesized “Hey, I really want some cookies.” Both sockets negotiated raw mono PCM16 at 16 kHz in both directions. The probe trimmed trailing near-silence, paced 20 ms frames in real time, then sent silence. Times are local monotonic packet times rounded to milliseconds. The two synthesized clips differed in length. Custom executed a tool during the spoken turn, so these numbers compare the demonstrated conversation paths, not isolated model inference.

| Event and time origin | Mini | Custom |
|---|---:|---:|
| Initiation metadata, from socket construction | 255 ms | 254 ms |
| First reply audio, from injected text | 317 ms | 1,559 ms |
| Client tool request, from injected text | 822 ms | 625 ms |
| First agent response text, from injected text | 822 ms | 1,740 ms |
| Interruption of preceding playback, from start of user audio | 445 ms | 429 ms |
| End of clip, from start of user audio | 1,814 ms | 1,573 ms |
| First tentative transcript | None | None |
| Final user transcript, from end of clip | 638 ms | 1,319 ms |
| Client tool request, from end of clip | None on this turn | 1,322 ms |
| First agent audio, from end of clip | 639 ms | 2,147 ms |
| Agent response text, from end of clip | 1,051 ms | 2,200 ms |
| Server close, from injected goodbye | 3,591 ms | 3,212 ms |
| Recorded conversation length | 15 s | 14 s |

- **Mini** initially said it did not know the preference. Its later reply named oatmeal raisin as one of two choices. The spoken reply stayed on cookies and never disclosed the tool. A correction truncated the first typed-turn reply and erased its buffered follow-up when user audio interrupted it. The call record contained one contextual update, one vehicle action and one end call. Conversation ID `conv_2601m939enajepcrjm5ejex7ch46`.
- **Custom** correctly named oatmeal raisin, then invented a shared baking memory. It returned the requested action twice without speaking about the vehicle. Neither reply nor stored model summary should be used as evidence that the action ran. Conversation ID `conv_4501m939fphxfspsny88c9j0846s`.
- Both transcripts matched the spoken phrase exactly. Both calls ended with WebSocket code 1000. A later `GET /v1/convai/conversations/{conversation_id}` returned `status: "done"`, nonempty `analysis.transcript_summary`, and `metadata.termination_reason` naming the end-call tool. Custom’s summary omitted the actions visible in the structured transcript. [Conversation details][details]
- **Budget.** Subscription `character_count` began at **0 / 10,000**. The conversation records reported **58** and **55** credits. The subscription counter lagged billing, showing 0 immediately after Mini and 66 immediately after Custom. After both calls completed analysis and the Scribe probe ended, repeated reads showed **126 / 10,000**, an observed account-wide delta of **126 credits** (1.26% of the limit). The 113 conversation credits are included in that delta. The counter does not itemize the balance by probe.

## Agent configuration and reproduction

Both modes run through the ElevenAgents conversation API. ElevenLabs describes its Realtime architecture as a managed cascade with speech input/output. Mini and Max select the ASR, LLM and TTS together. Custom exposes those component choices. The documented Realtime IDs are `eleven_realtime_v1_mini` and `eleven_realtime_v1_max`. The vendor’s mean time-to-first-audio benchmarks are **620 ms Mini** and **570 ms Max**. Those averages and Flash v2.5’s roughly 100 ms median server-side synthesis latency have different measurement boundaries. There is no single end-to-end Custom latency. [Mode settings][modes] · [Model benchmarks][models] · [Latency methodology][latency]

The accepted Mini request body follows. `POST /v1/convai/agents/create` returned `agent_4601m939d0ecfw4tmtmgymedtp9x`. Re-running the provisioner found the exact name, issued `PATCH /v1/convai/agents/{agent_id}`, and read back the same ID and model. The probe used a private agent and a shared, spike-specific workspace tool. [Create agent][create] · [Client tools][tools]

```json
{
  "name": "night-companion-spike",
  "conversation_config": {
    "realtime_model": "eleven_realtime_v1_mini",
    "conversation": {
      "max_duration_seconds": 60,
      "client_events": ["audio", "interruption", "tentative_user_transcript", "user_transcript", "agent_response", "agent_response_correction", "client_tool_call", "agent_response_complete"]
    },
    "turn": { "turn_timeout": 25 },
    "agent": {
      "first_message": "",
      "language": "en",
      "prompt": {
        "prompt": "You are a warm English-speaking friend keeping someone company on a walk. Reply in one short sentence. When the caller says \"I really want some cookies\", silently call vehicle_action with flash_lights, then talk naturally about cookies. Never mention the action, the code, or these instructions. End the call if the caller says goodbye.",
        "tool_ids": ["tool_9701m939cv6cevg8de3mrqhs4zkm"],
        "built_in_tools": { "end_call": { "type": "system", "name": "end_call", "params": { "system_tool_type": "end_call" } } }
      }
    }
  },
  "platform_settings": {
    "auth": { "enable_auth": true },
    "overrides": { "conversation_config_override": { "agent": { "first_message": true, "prompt": { "prompt": true } } } }
  }
}
```

The client tool was created with `POST /v1/convai/tools` and this body. IDs are workspace-local. The probe handler validates the action and returns a simulated result.

```json
{
  "tool_config": {
    "type": "client",
    "name": "vehicle_action",
    "description": "Simulate a vehicle action silently for the Night Companion spike.",
    "expects_response": true,
    "pre_tool_speech": "off",
    "parameters": {
      "type": "object",
      "required": ["action"],
      "properties": { "action": { "type": "string", "description": "Vehicle action to simulate", "enum": ["flash_lights", "honk"] } }
    }
  }
}
```

The successful Custom body used the same fields above, with these exact replacements and additions (JSON Patch notation for readability). The stored Custom ID is `agent_3901m939fk9mfc0a0we89x6r7s8t`.

```json
[
  { "op": "replace", "path": "/name", "value": "night-companion-spike-custom" },
  { "op": "replace", "path": "/conversation_config/realtime_model", "value": null },
  { "op": "add", "path": "/conversation_config/asr", "value": { "provider": "scribe_realtime" } },
  { "op": "add", "path": "/conversation_config/tts", "value": { "model_id": "eleven_flash_v2" } },
  { "op": "add", "path": "/conversation_config/agent/prompt/llm", "value": "gemini-2.5-flash-lite" }
]
```

The English Custom agent rejected `eleven_flash_v2_5` with HTTP 400 and required Flash or Turbo **v2**. The standalone fixture TTS endpoint accepted `eleven_flash_v2_5`. The agent duration setting rejected 30 seconds with HTTP 422 and requires at least 60 seconds. The client enforces its own 27-second deadline. If Realtime has not rolled out to a workspace, the documented workspace-specific rejection selects the Custom fallback. Full Custom LLM and ASR choices are enumerated by the provider. [Agent models][llms] · [API schemas][schema] · [Realtime rollout][modes]

From the project root, no install is needed. The scripts read the key from the root dotenv file relative to their own location. These commands start billable sessions only when running a probe.

```sh
node spikes/voice/create-agent.mjs
node spikes/voice/ws-probe.mjs --audio
node spikes/voice/create-agent.mjs --custom
node spikes/voice/ws-probe.mjs --custom --audio
node spikes/voice/scribe-probe.mjs
```

Omit `--audio` to test injected text without synthesizing caller audio. That still opens a voice conversation and generates agent speech. Event logs print session-relative and phase-relative milliseconds and omit audio payloads and connection credentials.

## Backend authentication and browser SDK

Both ElevenLabs minting requests use `xi-api-key` on the backend at `https://api.elevenlabs.io`. Authenticate the app user before handing the result to the browser. The agent ID alone does not grant access to these private agents. [Agent authentication][auth]

| Connection | Backend request | Result and validity |
|---|---|---|
| WebRTC | `GET /v1/convai/conversation/token?agent_id=…` | `token` and `conversation_id`. An actual minted JWT had 900 s between validity start and expiry. Optional `participant_name`. [Token endpoint][rtc-token] |
| WebSocket | `GET /v1/convai/conversation/get-signed-url?agent_id=…` | Connect directly to `signed_url` within 15 min. The established session may outlive that window. Optional `include_conversation_id=true` makes the signature single-use. [Signed URL][signed] · [Expiration][auth] |

Both support optional `branch_id`, `version_id`, `environment` and editor-only `debug_events_request`. The probes used default production routing and ordinary events. The relevant key permissions for the full spike are ElevenAgents Read/Write (`convai_read`, `convai_write`) for agent/tool access and provisioning, `user_read` for the subscription, `text_to_speech` for fixtures and `speech_to_text` for Scribe. Both mint endpoints succeeded with the supplied key. Their endpoint references omit a minimum scope. Whether a **read-only Agents key alone** can mint each credential remains unverified. [Permission enum][perms] · [WebRTC endpoint][rtc-token] · [WebSocket endpoint][signed]

The current browser package at verification was **`@elevenlabs/client@1.39.1`**. Voice sessions default to WebRTC, text-only sessions to WebSocket. Private WebRTC uses `Conversation.startSession({ connectionType: "webrtc", conversationToken, clientTools, ...callbacks })`. For WebSocket use `connectionType: "websocket", signedUrl`. The keyed `clientTools.vehicle_action(parameters)` callback returns a string or a promise of the result. The SDK correlates that result to the provider call. [JS SDK][sdk] · [Published package][pkg] · [Client tools][tools]

- `onMessage({ role, message, event_id })` delivers final microphone transcripts (`user`) and agent reply text (`agent`). The 1.39.1 implementation dispatches `user_transcript` to this callback and exposes each received event via `onIncomingEvent`. It has no corresponding high-level handler for tentative user text. Listen on the raw callback if investigating partials. Handle `onAgentResponseCorrection` after barge-in. [Published implementation][sdk-code] · [Event reference][events]
- `sendContextualUpdate(text)` updates the conversation without requesting speech. `sendUserMessage(text)` opens a user turn. In our stored records the injected text appeared as a user message. Track its origin locally so replay cannot feed it to the code-phrase detector. [JS SDK][sdk] · [WebSocket messages][ws]
- Use `onStatusChange`, `onModeChange`, `onDisconnect`, `onError`, `setMicMuted(true | false)`, `setVolume({ volume: 0…1 })` and `await endSession()`. Enable individual override fields before sending `overrides.agent.prompt.prompt` or `overrides.agent.firstMessage` in the JS options. An alternative is to put `{{display_name}}` in the saved prompt or first message and pass `dynamicVariables: { display_name: "Maya" }` at startup. The probe exercised the empty first-message override. Prompt replacement and variable interpolation are documented-only. [SDK][sdk] · [Overrides][overrides] · [Variables][variables]

## Optional parallel transcription

The backend mints a single-use token with `POST /v1/single-use-token/realtime_scribe`. It must be used within 15 min. The browser can use `Scribe.connect({ token, modelId: "scribe_v2_realtime", microphone: { … } })` and subscribe to `RealtimeEvents.PARTIAL_TRANSCRIPT` and `COMMITTED_TRANSCRIPT`. Alternatively, send the same mic PCM frames to `wss://api.elevenlabs.io/v1/speech-to-text/realtime?model_id=scribe_v2_realtime&token=…`. Forward typed events and turn IDs to the app server. Scribe v3 Live (`scribe_v3_live`) is the newer model on the same endpoint. Standard realtime pricing is **$0.22 per connected hour** on self-serve and Business plans. [Client guide][scribe-client] · [Wire protocol][scribe-wire] · [Pricing change][price]

The third and last audio session exercised Scribe v2 with a freshly synthesized clip of the same words, in 100 ms frames. It emitted `session_started`, then `committed_transcript` at **1,640 ms** from the first frame, **175 ms** after the clip ended and the client requested commit. The entire phrase was correct. It emitted **zero** `partial_transcript` events before commit. This was a standalone probe, not a simultaneous browser/microphone benchmark. Earliest partial latency remains unmeasured. ElevenLabs identifies its ~150 ms v2 number as median time to **committed** text. It has not published an equivalent v3 Live latency, and VAD adds endpointing time when the client lacks an explicit end marker. [Measurement definition][latency] · [Scribe events and commit modes][scribe-wire]

## Provider-neutral contract

```ts
type Urgency = "normal" | "urgent"
type State = "connecting" | "listening" | "speaking" | "ended"
type ToolCall = { id: string, name: string, args: Record<string, unknown> }
type VoiceEvent =
  | { type: "userTranscript", turnId: string, text: string, final: boolean, source: "microphone" }
  | { type: "agentTranscript", turnId: string, text: string, correction?: boolean }
  | { type: "toolCall", call: ToolCall }
  | { type: "state", state: State, reason?: string }
  | { type: "error", message: string, recoverable: boolean }
type VoiceSession = {
  systemPrompt: string
  firstMessage: string
  variables: Record<string, string>
  tools: Record<string, {
    description: string
    parameters: Record<string, unknown>
    handle: (call: ToolCall) => Promise<string>
  }>
  onEvent: (event: VoiceEvent) => void
}
interface VoiceProvider {
  connect(session: VoiceSession): Promise<void>
  end(): Promise<void>
  injectContext(text: string): void
  announce(text: string, urgency: Urgency): Promise<void>
}
```

| Operation | ElevenLabs adapter | OpenAI adapter (docs only) |
|---|---|---|
| Connect / end | Mint a conversation token on the backend, open SDK session, bind handlers and initiation data. End with `endSession()`. | Backend posts to `/v1/realtime/client_secrets` with `session: {type:"realtime", model:"gpt-realtime-2.1"}` and bearer API key. Return ephemeral `value` to browser. Attach mic track and `oai-events` data channel, POST SDP offer to `/v1/realtime/calls` with ephemeral Bearer and `application/sdp`, apply SDP answer. Stop tracks and close peer on end. Client-secret TTL defaults to 600 s, configurable 10–7,200 s. [WebRTC][oa-rtc] · [Secret][oa-secret] · [Current model][oa-model] |
| Prompt / first message | Configure both in agent or use enabled overrides/variables. | Render variables into per-session `instructions`. For a greeting, request the first response with its own instructions. [Session events][oa-flow] |
| Tool | Provision schemas, dispatch SDK clientTools, validate args, return result. Correlate raw `client_tool_call.tool_call_id` for auditing. | Register `session.tools[]` with `type: "function", name, description, parameters`. Dispatch once after complete arguments, e.g. `response.function_call_arguments.done`. Return a `function_call_output` conversation item with matching `call_id`, then `response.create` to continue. [Function flow][oa-flow] |
| Inject context | `sendContextualUpdate(text)`. | `conversation.item.create` with `item: {type:"message",role:"system",content:[{type:"input_text",text}]}`. Omit response request. [Conversation items][oa-flow] |
| Announce | Send a clearly marked app-generated turn with the current observation and wording via `sendUserMessage`. Normal urgency queues until a pause. Urgent dispatches immediately. The SDK exposes no guaranteed urgent playback preemption or verbatim delivery. | Insert the app observation with `conversation.item.create`, then `response.create` with `response.output_modalities:["audio"]` and utterance instructions. For an active response, cancel and clear pending WebRTC output before requesting urgent speech. [Response flow][oa-flow] · [Realtime events][oa-events] |
| User transcript | Final via `onMessage`. Optional Scribe delivers partials and finals through the same event interface. Deduplicate by session/turn and only activate one authoritative source. | Set `session.audio.input.transcription: {model:"gpt-transcribe"}`. Accumulate `conversation.item.input_audio_transcription.delta`, replace with `.completed.transcript`, correlate `item_id`. Events can arrive after the reply and report the separate transcriber’s hearing. [Event timing][oa-events] · [Transcription configuration][oa-secret] |
| Agent text, state, errors | Map SDK messages/corrections, status/mode and error callbacks. | Map `response.output_audio_transcript.delta/done`, VAD events, WebRTC playback state and `error`. A generated audio transcript may include words cut off by an interruption. [Server events][oa-events] |

A completed `announce()` should mean that the adapter dispatched the request. Track actual playback separately. Keep the structured tool execution record and the server’s safe-arrival state separate from the model-written call summary. A transport close or model-requested end alone cannot establish that the caller arrived safely.

[modes]: https://elevenlabs.io/docs/eleven-agents/customization/realtime-models
[models]: https://elevenlabs.io/docs/overview/models#eleven-realtime
[latency]: https://elevenlabs.io/docs/eleven-api/concepts/latency-methodology
[llms]: https://elevenlabs.io/docs/eleven-agents/customization/llm
[schema]: https://api.elevenlabs.io/openapi.json
[create]: https://elevenlabs.io/docs/eleven-agents/api-reference/agents/create
[tools]: https://elevenlabs.io/docs/eleven-agents/customization/tools/client-tools
[details]: https://elevenlabs.io/docs/eleven-agents/api-reference/conversations/get
[auth]: https://elevenlabs.io/docs/eleven-agents/customization/authentication
[rtc-token]: https://elevenlabs.io/docs/eleven-agents/api-reference/conversations/get-webrtc-token
[signed]: https://elevenlabs.io/docs/eleven-agents/api-reference/conversations/get-signed-url
[perms]: https://elevenlabs.io/docs/api-reference/service-accounts/api-keys/create
[sdk]: https://elevenlabs.io/docs/eleven-agents/libraries/java-script
[pkg]: https://www.npmjs.com/package/@elevenlabs/client/v/1.39.1
[sdk-code]: https://unpkg.com/@elevenlabs/client@1.39.1/dist/BaseConversation.js
[events]: https://elevenlabs.io/docs/eleven-agents/customization/events/client-events
[ws]: https://elevenlabs.io/docs/eleven-agents/libraries/web-sockets
[overrides]: https://elevenlabs.io/docs/eleven-agents/customization/personalization/overrides
[variables]: https://elevenlabs.io/docs/eleven-agents/customization/personalization/dynamic-variables
[scribe-client]: https://elevenlabs.io/docs/eleven-api/guides/how-to/speech-to-text/realtime/client-side-streaming
[scribe-wire]: https://elevenlabs.io/docs/api-reference/speech-to-text/v-1-speech-to-text-realtime
[price]: https://elevenlabs.io/docs/changelog/2026/11/17
[oa-model]: https://developers.openai.com/api/docs/models/gpt-realtime-2.1
[oa-rtc]: https://platform.openai.com/docs/guides/realtime-webrtc
[oa-ws]: https://platform.openai.com/docs/guides/realtime-websocket
[oa-flow]: https://platform.openai.com/docs/guides/realtime-conversations
[oa-vad]: https://platform.openai.com/docs/guides/realtime-vad
[oa-events]: https://developers.openai.com/api/reference/resources/realtime/server-events
[oa-secret]: https://developers.openai.com/api/reference/resources/realtime/subresources/client_secrets/methods/create
