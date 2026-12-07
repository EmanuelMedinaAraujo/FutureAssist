# Night Companion architecture

## System overview

![The browser exchanges state and final speech with the server, and live audio with the selected provider](overview.svg)

The title-screen selection is bound to the playthrough. The browser handles the garage, camera rendering, HUD and media playback. The server owns the companion state, phrase matching, camera observations and simulated escalation. Provider credentials stay on the server.

## Provider components

![Gemini streams audio through a WebSocket, ElevenLabs uses ElevenAgents WebRTC, and GPT Live combines direct WebRTC with an OpenAI sideband, transcription and Responses](architecture.svg)

| Provider | Audio and reasoning | Simulator inputs |
| --- | --- | --- |
| [Gemini Live](gemini-live.md) | The browser streams microphone PCM over WebSocket and plays the returned audio through Web Audio. Gemini also accepts a marked camera JPEG when asked. | Final transcripts and tool results go to server policy. Gemini Flash-Lite can interpret unfamiliar wording. |
| [ElevenLabs Max](elevenlabs.md) | The ElevenAgents SDK connects over WebRTC with a short-lived conversation token. ElevenLabs manages recognition, turn-taking, reasoning and synthesis. | Final transcripts and structured camera tool results are available to the app. The same optional Flash-Lite fallback is used if configured. |
| [GPT Live](gpt-live.md) | WebRTC carries audio between Chrome and OpenAI. A server sideband sends queued cues and reflects microphone audio to Realtime transcription. | Realtime transcription provides final turns. Decisions advises arrival interpretation. Managed Responses reads fresh camera observations and consented memories. The images stay in Chrome. |

For every provider, the server classifies the meaning of the finalized reply before accepting or declining the phone offer.

## State and playback

```mermaid
flowchart LR
  A[Camera frame or final speech] --> B[Server checks current state]
  B --> C[Show camera alert and still]
  B --> D[Run simulated action or ring a contact]
  C --> E[Speak at a pause]
  D --> E
  B --> F[Confirm arrival or hang-up]
  F --> G[Drain current speech]
  G --> H[Play one goodbye]
  H --> I[Close call and continue into lift]
```

The approach cue uses the person’s current position and the camera observations. A turn-away can replace a pending approach cue. Contact acknowledgement comes from the simulated friend’s phone. The goodbye plays as a clip in the browser so the end of playback gates the lift sequence.

[GPT Live sideband and timing details](gpt-live.md) · [Evaluation](evals.md) · [Deployment](production.md)
