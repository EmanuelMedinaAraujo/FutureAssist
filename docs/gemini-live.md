# Gemini Live

Gemini 4 Live handles native audio and can view the marked camera still when the caller asks. Chrome captures microphone PCM in an audio worklet and schedules the assistant's speech for playback in Web Audio.

```mermaid
sequenceDiagram
    participant B as Chrome and Web Audio
    participant S as Night Companion server
    participant G as Gemini Live
    B->>S: Start voice session
    S->>G: Request one-use token locked to model, prompt and tools
    S-->>B: Ephemeral session token
    B->>G: Microphone PCM and requested JPEG over WebSocket
    G-->>B: Native voice, finalized transcript and tools
    B->>S: Final microphone turn or requested action
    S-->>B: Verified state and current camera observation
    B->>G: Send the camera update at a pause
    B->>B: Play one goodbye after the voice turn drains
```

The simulator uses fresh camera observations for alerts. It shows a status and still when it detects an approach. Final speech and current walk state gate actions and arrival. Gemini Flash-Lite can interpret unfamiliar wording when configured.

[Provider overview](architecture.md) · [Evaluation](voice-comparison.md) · [Gemini Live API](https://aistudio.google.com/api-reference/live)
