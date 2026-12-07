# ElevenLabs

Night Companion defaults to **Eleven Realtime v1 Max**. ElevenAgents manages speech recognition, turn-taking, reasoning and voice synthesis. Chrome connects through the ElevenAgents WebRTC SDK.

```mermaid
sequenceDiagram
    participant B as Chrome and ElevenAgents SDK
    participant S as Night Companion server
    participant E as ElevenAgents Max
    B->>S: Start voice session
    S->>E: Provision Mara and mint conversation token
    S-->>B: Short-lived token
    B->>E: Microphone audio over WebRTC
    E-->>B: Speech, finalized transcript and tool calls
    B->>S: Final microphone turn or requested action
    S-->>B: Verified state, effects and escalation
    B->>E: Camera facts or verified tool result
    B->>B: Play one goodbye after the voice turn drains
```

The server uses a scoped ElevenLabs key for agent and tool provisioning. The app supplies fresh camera observations as structured data and displays stills locally. Final microphone speech can trigger an approved simulator action even when the agent skips a tool call. Use `ELEVENLABS_REALTIME_MODEL=eleven_realtime_v1_mini` to opt into Mini.

[Provider overview](architecture.md) · [Evaluation](voice-comparison.md) · [ElevenLabs realtime models](https://elevenlabs.io/docs/eleven-agents/customization/realtime-models)
