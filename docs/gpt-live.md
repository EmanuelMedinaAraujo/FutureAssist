# GPT Live implementation

Select **GPT Live** from the title screen. A configured server needs OpenAI access to GPT Live, Realtime transcription, Responses and Models read. The [deployment guide](production.md) lists the settings.

## Media and control

Chrome exchanges audio directly with `gpt-live-1.1` over WebRTC. The server exchanges SDP and attaches a sideband to the same provider session. The browser data channel observes the session and captions. The long-lived credential stays on the server.

```mermaid
sequenceDiagram
    participant B as Chrome
    participant S as Car services
    participant L as GPT Live
    participant A as Realtime transcription
    participant R as Responses
    B->>S: WebRTC offer
    S->>L: Start a session and attach the sideband
    S-->>B: SDP answer
    B->>L: Microphone audio
    L-->>B: Assistant audio
    L->>S: Reflected mic PCM and Decisions hints
    S->>A: Reflected PCM
    A-->>S: Final microphone turn
    opt Camera or consented memory lookup
      L->>R: Managed delegation
      R->>S: Read-only tool request
      S-->>R: Validated tool result
    end
    S->>L: Queue an update at a pause
    S->>B: Confirmed ending
    B->>B: Drain live speech and finish goodbye clip
    B->>S: End the call
```

- **Intent.** GPT Live's text fragments are advisory. A completed Realtime transcription gates simulator actions. Unfamiliar eligible wording can go to Responses. The app checks recent camera location for inferred arrival.
- **Updates.** A new cue waits for browser playback, the speech pause and the previous cue’s start. Factual camera updates use commentary events. The server rechecks the track before dispatch.
- **Goodbye.** Chrome drains live speech and waits for the clip’s media-ended event. The server can render a cached greeting-length farewell. The included WAV is the fallback.
- **Camera and memory.** Managed Responses reads structured camera facts and one relevant consented memory. Chrome displays the camera still locally.

[Provider architecture](architecture.md) · [Evaluation](evals.md) · [WebRTC reference](https://developers.openai.com/api/docs/guides/voice-webrtc?voice-api=live) · [Sideband reference](https://developers.openai.com/api/reference/resources/live/sideband-websocket)
