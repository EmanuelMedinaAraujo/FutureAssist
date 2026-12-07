# Night Companion architecture

## System overview

![The browser exchanges state and final speech with the server, and live audio with the selected provider](overview.svg)

The title-screen selection is bound to the playthrough. The browser handles the garage, camera rendering, HUD and media playback. The server owns the companion state, phrase matching, camera observations and simulated escalation. Provider credentials stay on the server.

## Provider components

![Gemini streams audio through a WebSocket, ElevenLabs uses ElevenAgents WebRTC, and GPT Live combines direct WebRTC with an OpenAI sideband, transcription and Responses](architecture.svg)

| Provider | Tool calls | Live context | Saved memory |
| --- | --- | --- | --- |
| [ElevenLabs Max and Mini](elevenlabs.md) | SDK browser callbacks return structured camera facts | SDK context updates | Up to eight notes as session variables |
| [Gemini Live](gemini-live.md) | Browser functions return results and can send a camera JPEG | Text updates over the Live WebSocket | Up to eight notes in the initial prompt |
| [GPT Live](gpt-live.md) | Managed Responses calls server handlers for camera facts and memory | Server sideband updates and Decisions hints for arrival | One relevant note on explicit request |
| OpenAI Realtime (optional) | Browser function calls and results over the WebRTC data channel | System messages on the same data channel | Up to eight notes in the initial prompt |

For every provider, the server classifies the finalized reply before accepting or declining the phone offer. It authorizes vehicle effects from final speech and checks that contact requests name a saved contact during a live session.

## Memory

Saved notes live in the app’s SQLite store. Settings controls memory use and deletion. When the Gemini summarizer is configured, eligible opted-in conversations can add up to three filtered notes after a call. The GPT Live demo retrieves existing notes.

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
