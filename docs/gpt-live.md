# Night Companion with GPT-Live

GPT-Live is the default in this branch. Supply `OPENAI_API_KEY` in the ignored root `.env` or the server environment. Use a project with GPT-Live, Responses, and Realtime access. The startup check uses Models read access. Open the local app in Chromium, allow microphone access, and start the drive-in.

## Architecture

```mermaid
flowchart LR
    subgraph Browser
        Player["Phone, captions, and simulator"]
        RTC["WebRTC microphone and speaker track"]
        Clip["Local farewell player"]
    end
    subgraph App["Night Companion server"]
        Policy["Companion state and simulator rules"]
        Sideband["GPT-Live sideband"]
        Store["Opt-in memory and current camera observations"]
    end
    subgraph OpenAI
        Live["GPT-Live 1.1 · Marin"]
        ASR["Realtime transcription"]
        Decisions["Decisions transcript trigger"]
        Responses["Managed Responses · GPT-6 Luna"]
        Verify["Responses · finalized intent check"]
        Render["Realtime 2.1 mini · farewell rendering"]
    end
    RTC <-->|"Native audio"| Live
    Player <-->|"App socket and SDP exchange"| Policy
    Sideband <-->|"Events and trusted cues"| Live
    Live --> Decisions
    Decisions -->|"Source-linked hint"| Sideband
    Live <-->|"Delegated work"| Responses
    Sideband -->|"Reflected microphone PCM"| ASR
    ASR -->|"Completed ASR item"| Policy
    Policy <-->|"Unfamiliar offer or arrival wording"| Verify
    Sideband <-->|"Validated read-only functions"| Store
    Policy --> Sideband
    Render -->|"Cached, transcript-checked WAV"| Clip
    Clip -->|"Playback ended"| Player
```

The server exchanges the browser's SDP at `POST /v1/live/sessions`, then attaches with the returned session ID at `/v1/live/sessions/{id}/attach`. The app returns only the SDP answer. The browser data channel observes startup, assistant captions, and closure. Its allowed client event set is empty. The app WebSocket ties the call to one simulator connection. The project key stays on the server. [GPT-Live WebRTC](https://developers.openai.com/api/docs/guides/voice-webrtc?voice-api=live), [Sideband WebSocket reference](https://developers.openai.com/api/reference/resources/live/sideband-websocket)

GPT-Live transcript fragments lack a completed-turn event. The sideband relays reflected microphone PCM to a Realtime transcription socket using `gpt-transcribe` and server voice activity detection. The app requires both the speech-stop event and the completed transcript for the same item. A newer speech item invalidates older pending work. A final arriving 4.5 seconds or more after speech stop is discarded. Clear offer replies, both safety phrases in a single turn, and vehicle commands use the existing deterministic matcher and companion state. Contact and vehicle effects run inside the simulator. [GPT-Live transcript fragments](https://developers.openai.com/api/docs/guides/live-conversations), [Realtime transcription](https://developers.openai.com/api/docs/guides/realtime-transcription), [Voice activity detection](https://developers.openai.com/api/docs/guides/realtime-vad)

When local rules cannot resolve an offer reply or a plausible arrival near the elevator, the server checks the finalized utterance with a bounded, structured Responses request. A Decisions hypothesis can flag a disagreement only when its source is the last GPT-Live fragment of text that matches the whole finalized utterance. A missing hint permits the finalized-text check to continue. Ambiguous, contradictory, expired, and superseded results leave state alone. Arrival also checks phone state and a fresh elevator observation. The configured spoken arrival phrase remains an explicit confirmation. [Decisions transcript triggers](https://developers.openai.com/api/docs/guides/decisions-voice)

Managed Responses delegates questions about a previous conversation or the current cameras. When a finalized lookup request has no active delegation or the completed response skipped the tool, the server can start one targeted lookup on that turn. It validates completed function calls and returns one matching saved detail after a direct, finalized recall request and a current opt-in check. Camera results contain recent structured simulator observations, refreshed even while Lena stands still. Recognized display requests open a local still on the phone. The model's tools only read. The phone indicators and simulator events carry the application’s verified action status. GPT-Live speech is generated live and may disregard its instruction to avoid action claims. [Managed Responses and custom tools](https://developers.openai.com/api/docs/guides/live-delegation?delegation-mode=responses), [Starting a delegation from the server](https://developers.openai.com/api/training/gpt-live/6-built-in-delegation-with-decisions)

**Delegation choice.** Managed Responses provides conversation context and the backend tool loop. Client delegation is a separate startup mode and would give the server control over backend model choice, context, and result delivery. Both would use the same local authorization policy. This branch implements managed Responses and evaluates tool completion and playback around it.

## Offer, warning, and farewell

```mermaid
sequenceDiagram
    participant B as Browser
    participant P as Night Companion server
    participant L as OpenAI GPT-Live
    participant T as OpenAI transcription
    participant R as OpenAI Responses

    B->>P: Create call with WebRTC SDP offer
    P->>L: Start restricted Live session with managed Responses and Decisions
    P->>L: Attach server sideband
    P-->>B: SDP answer
    B->>L: Direct WebRTC microphone audio
    L-->>B: Direct WebRTC assistant audio
    L-->>P: Reflected mic audio and advisory Decisions events
    P->>T: Forward PCM for finalized transcription
    T-->>P: Speech stopped and completed item
    opt Unfamiliar offer reply or arrival near the elevator
        P->>R: Verify the complete utterance
        R-->>P: Structured intent
    end
    P-->>B: Confirmed acceptance rings the phone
    B->>P: Answer phone
    P->>L: Speak the handover and any eight-metre warning at a pause
    opt Consented memory lookup
        L->>R: Delegate with conversation context
        R-->>P: Completed private function call
        P->>R: Validated tool result and continuation
        R-->>L: Read-only finding for speech
    end
    P-->>B: Verified ending requests farewell
    B->>B: Wait for current playback to quiet, then play the local clip
    B->>B: Farewell media ended
    B-->>P: Ended and release transport
    P->>L: Close Live session
```

The browser samples the Web Audio output for speaking and quiet. That estimate, plus the gap in generated audio, lets queued warnings wait for a pause. The server rechecks the tracked position before dispatch. The browser handles the farewell as a separate clip and waits for its `ended` event before closing. The server renders one generic line with Realtime 2.1 mini and checks its completed transcript before serving the WAV. If rendering or playback startup fails, the browser tries an installed local English voice. If neither plays, it reports failure and still releases the call. A transport or provider event cannot prove listener-side playback completion. [GPT-Live playback guidance](https://developers.openai.com/api/docs/guides/live-conversations), [Realtime speech generation](https://developers.openai.com/api/docs/guides/custom-voices)

## Evaluation

| Run | Command or walkthrough | Evidence |
| --- | --- | --- |
| Mocked policy and protocols | `pnpm test` | Final-turn correlation, paraphrased acceptance, negation, combined phrases, duplicate and late delivery, missing final, memory consent, malformed tool arguments, warning during speech, and close ordering. |
| Mocked upstream, real Chromium media | `pnpm e2e:gpt-live` | Negotiates real Chromium peers, checks microphone RTP and browser output, and plays a 1.1-second local clip while exercising the provider’s drain logic. |
| Live OpenAI | `pnpm e2e:gpt-live --live --env-file /path/to/authorized.env` and the [manual walkthrough](manual-test.md#gpt-live) | The Chromium smoke passed with OpenAI on 2026-12-06. It verified an audible offer, spoken acceptance, phone pickup, a managed camera lookup, verified arrival, and the entire local farewell before teardown. |

One Chromium loopback run measured 91 ms from the simulated turn-end receipt to playback activity, 1,149 ms of local clip playback, and 3,309 ms from the farewell request to completed playback. The mocked delegation test checks a 220 ms fixture round trip and a 6,500 ms missing-result deadline. These numbers come from local fixtures.

The live run observed first playback at 777 ms, 1,604 ms, and 43 ms after the browser received the three turn-end events. The camera delegation took 1,233 ms. The farewell WAV played for 2,392 ms and ended 5,263 ms after the request, including the wait for the preceding speech to clear. These are measurements from one run. A separate live Responses check accepted a zstd-compressed intent request and returned the expected label.

The 2026-12-07 Chromium run also verified that the spoken offer explicitly asks to call the phone without reading markup, that pickup introduces Mara and gives the exit cue and lift directions, and that clicking **Exit the car** begins the walk.

The browser marks `gpt-live:turn-to-first-playback` from receipt of the server's speech-stop notification to the first non-silent samples observed in the playback graph. It includes local scheduling and excludes the configured VAD silence window. A reply already playing at the boundary gets an overlap marker. The server logs `live.delegation_end` from delegation creation to the final managed Responses completion or timeout. This measures backend round trip, before speech. `gpt-live:farewell-drained` gives request-to-drain and start-to-drain timing for the local clip. [GPT-Live voice evaluation guide](https://developers.openai.com/cookbook/examples/audio/voice_agent_evaluation)

The app requests `store: false` for the Live session and the independent intent check. Saved local memories stay opt-in and deletable. The Live route retrieves existing consented memories on demand and leaves new memory summarization to the legacy provider flow.
