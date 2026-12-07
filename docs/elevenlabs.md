# ElevenLabs

Night Companion defaults to **Eleven Realtime v1 Max** over the ElevenAgents WebRTC SDK. Mini uses the same integration.

- **Tools.** ElevenAgents calls browser functions. `show_camera` puts a marked still on the phone and returns structured detections to Mara. Vehicle, contact, and hang-up requests go through the server’s checks. [ElevenLabs client tools](https://elevenlabs.io/docs/eleven-agents/customization/tools/client-tools)
- **Context.** The app sends live garage state, lift distance, and camera coverage through SDK context updates. It queues spoken warnings until a pause. [ElevenLabs context events](https://elevenlabs.io/docs/eleven-agents/customization/events/client-to-server-events)
- **Memory.** When memory is enabled, the server supplies up to eight saved notes as session variables. Mara can bring up the demo’s cookie bake-off during conversation. [Shared memory](architecture.md#memory)

```mermaid
sequenceDiagram
    participant B as Browser and ElevenAgents SDK
    participant S as Night Companion server
    participant E as ElevenAgents Max
    S-->>B: Conversation token and profile variables
    B->>E: Start session with opted-in memories
    S-->>B: Live garage and call state
    B->>E: Send contextual update
    E->>B: Call show_camera
    Note over B: Display the marked still on the phone
    B-->>E: Return structured camera facts
    B->>S: Relay final speech and action requests
```

[Provider overview](architecture.md) · [Deployment](production.md) · [Evaluation](voice-comparison.md)
