# GPT Live

**GPT Live 1.1** carries audio and captions over WebRTC. The server uses a sideband connection to steer the same call and sends reflected microphone audio to Realtime transcription. [Deployment](production.md)

- **Tools.** GPT Live delegates camera and memory questions to Responses. The server fulfills two read-only functions, `read_camera_observations` and `find_conversation_memory`. It returns structured facts while Chrome displays the camera still. [Responses delegation](https://developers.openai.com/api/docs/guides/live-delegation)
- **Context.** The server sends current garage and call state through `session.thinking.append`. Camera warnings use commentary queued for a pause.
- **Memory.** With memory enabled, “What book did I tell you about?” can retrieve one relevant note from the local store. [Shared memory](architecture.md#memory)
- **Decisions.** A transcript trigger labels incoming speech as `arrived` or `unclear`. The app uses that label as a hint and checks the finalized turn and lift proximity before confirming an inferred arrival. Phone offers use the same semantic classifier as the other providers. [Decisions in GPT Live](https://developers.openai.com/api/docs/guides/decisions-voice)

```mermaid
sequenceDiagram
    participant B as Chrome
    participant S as Car services
    participant L as GPT Live
    participant A as Realtime transcription
    participant R as Responses
    B->>L: Speak over WebRTC
    S->>L: Append garage and call context over sideband
    L-->>S: Transcript fragments and Decisions hints
    L-->>S: Reflected microphone audio
    S->>A: Transcribe the reflected audio
    A-->>S: Final turn
    opt Possible arrival near the lift
      S->>S: Verify arrival intent and lift proximity
    end
    opt Camera or memory question
      L->>R: Delegate the lookup
      R->>S: Call the read-only tool
      S-->>R: Return camera facts or one opted-in memory
      R-->>L: Return findings
    end
    L-->>B: Speak the reply
```

After a confirmed ending, Chrome plays the full goodbye before closing the call. The server can cache a rendered farewell and falls back to the bundled WAV.

[Provider architecture](architecture.md) · [Evaluation](evals.md) · [Sideband reference](https://developers.openai.com/api/reference/resources/live/sideband-websocket)
