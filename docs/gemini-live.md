# Gemini Live

**Gemini 4 Live** streams native audio over WebSocket. Chrome captures microphone PCM in an audio worklet and plays replies through Web Audio.

- **Tools.** Gemini calls functions declared at setup. The browser handles them and returns a result with the original call ID. For `show_camera`, the browser also sends Gemini the JPEG shown on the phone. [Gemini Live tools](https://aistudio.google.com/docs/live-api/tools)
- **Context.** The browser adds garage facts as text without opening a new reply. A queued warning asks Gemini to speak at a pause.
- **Memory.** The server puts up to eight opted-in notes in the initial system prompt. Gemini can use them to personalize the conversation. [Shared memory](architecture.md#memory)

```mermaid
sequenceDiagram
    participant B as Chrome and Web Audio
    participant S as Night Companion server
    participant G as Gemini Live
    S->>G: Request token bound to prompt and tool schemas
    S-->>B: One-use token and prompt with opted-in memories
    B->>G: Open Live session and stream audio
    S-->>B: Live garage and call state
    B->>G: Add text context with turnComplete false
    G->>B: Call show_camera with a call ID
    Note over B: Display the marked still on the phone
    B-->>G: Return the function result and send the JPEG
    B->>S: Relay final speech and action requests
```

[Provider overview](architecture.md) · [Evaluation](voice-comparison.md) · [Gemini Live API](https://aistudio.google.com/api-reference/live)
