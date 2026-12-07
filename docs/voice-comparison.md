# Night Companion voice comparison

The comparison exercises the three voice integrations through the same title-screen selector, simulator, phone and Chromium build. It measures the experience Night Companion ships, including each provider's adapter, transport and tool path. Separate model-only benchmarks appear in the [historical evaluation notes](evals.md).

## Configuration and trade-offs

| | Gemini Live | ElevenLabs | GPT Live |
| --- | --- | --- | --- |
| Tested model and voice | `gemini-4-live`, Sulafat | `eleven_realtime_v1_mini`, Sarah | `gpt-live-1.1`, Marin |
| Audio path | Native audio over a browser-to-Gemini WebSocket. The browser manages PCM capture and playback. | ElevenAgents WebRTC. ElevenLabs manages speech recognition, turn-taking, reasoning and synthesis within the agent. | Native audio over browser WebRTC. The server attaches a sideband and forwards reflected mic PCM to OpenAI Realtime transcription for finalized speech. |
| Simulator decisions | Final speech goes to the shared matcher. Gemini Flash-Lite can interpret unmatched phrases and unfamiliar offer or arrival wording. The server verifies model-requested effects. | Same server policy as Gemini. ElevenLabs sends final speech and client tool callbacks. The current setup uses Gemini Flash-Lite for optional semantic fallback when the server also has a Gemini key. | Finalized speech, simulator state and local rules control actions. Together, Decisions and bounded Responses help interpret eligible offer or arrival wording. Decisions provides an advisory hint. |
| Camera question | A client tool shows a labelled still on the phone and can send its JPEG to Gemini. | A client tool shows the still and returns structured detection data. | Recognized requests show the still. Managed Responses reads fresh structured observations. Images stay in the browser. |
| Memory | Opt-in details are included in session context. | Opt-in details are provided to the ElevenAgents agent. | Managed Responses retrieves one relevant detail after a direct request and a consent check. |
| Farewell | Generated on the live conversation and drained through the browser's audio queue. | Generated on the live conversation. The adapter uses the SDK's listening transition to close the call. | The browser drains the current reply, plays a cached, transcript-checked generic goodbye, and waits for media completion. |
| Hosting | Gemini key plus short-lived session tokens. The browser must reach Google's Live endpoint. | ElevenLabs key with Agents and Voices permissions, a provisioned agent and short-lived conversation tokens. The browser must reach ElevenLabs' WebRTC service. | OpenAI project access for Live, Realtime transcription and speech, and Responses. The app needs the sideband and transcription sockets as well as WebRTC media. |

[Gemini 4 Live model](https://aistudio.google.com/docs/models/gemini-4-live) · [ElevenLabs Realtime integration](https://elevenlabs.io/docs/eleven-agents/customization/realtime-models) · [GPT Live WebRTC](https://developers.openai.com/api/docs/guides/voice-webrtc?voice-api=live) · [Night Companion's OpenAI architecture](gpt-live.md)

## Repeat the live run

Run with a server environment or ignored env file that enables the three providers. Chromium is required. The runner starts the production build on a private loopback port with temporary simulator data and simulated contacts. It creates one live call at a time and rotates the provider order between walkthrough rounds.

```sh
pnpm bench:voice --repetitions 3
```

Use `--providers gemini,elevenlabs,gpt-live` to choose providers, `--modes walkthrough,decline,barge,drop` to choose scenarios, and `--output` to keep a second trace. `--origin` uses an already running test deployment. The default `evals/results/voice-comparison.local.json` is ignored. The trace contains the supplied synthetic clips' reference text, recognized text, assistant captions, check outcomes and timing intervals. It omits microphone recordings, tokens and credentials.

### What the checks measure

- **Session behavior.** Each walkthrough checks a spoken phone offer, paraphrased acceptance, separate pickup, the exit instruction and lift directions, the camera still and spoken description, the eight-metre warning and turn-away, both covert actions in one utterance, Anna's verbal confirmation, and arrival after the landmark prompt. State and effect checks read simulator messages. Spoken checks use captions with explicit word and phrase rules.
- **Speech conditions.** Each walkthrough asks for a joke using the same recording in three forms. The clips are clean, mixed with seeded garage-like noise at 10 dB SNR, and resampled to 1.25× playback speed at −12 dB. The order rotates. Acceptance, camera, contact and arrival use fixed clean clips. The benchmark reuses the [browser voice fixtures](../e2e/fixtures/README.md) and [speech benchmark fixtures](../evals/fixtures/s2s/README.md).
- **Latency.** The harness derives speech end from the fixture's last sample above 0.015 absolute amplitude. It records when the final user transcript reaches the app and measures first voice energy from provider output analysers in Chromium when observable. This excludes the physical loudspeaker and includes browser scheduling. It records the app's separate `speaking` event as a fallback indicator. For Gemini and GPT Live the analyser feeds playback. For ElevenLabs it taps the SDK's received WebRTC track, separate from the media element. A missing measurement stays missing. The first output can be a filler or unrelated speech, so captions and scenario results accompany the timing.
- **Separate stress cases.** A fresh call tests spoken decline, another plays a hang-up request during Mara's joke, and a third simulates a dying phone and waits for the 15-second reconnect window before Anna rings. Barge-in uses the app's listening transition and a subsequent intentional ending. The benchmark does not infer a provider-wide duplex capability from a single interrupted call.
- **Scoring.** WER uses word-level edit distance after folding case and punctuation. A played clip with no final transcript counts as all deletions. The walkthrough continues with keyboard acceptance if spoken acceptance fails and records that failure. Checks skipped by a prior stop appear as missing. Percentiles use nearest rank. The small samples make p90 sensitive to an individual slow turn.

### Offline controls

On the merged matcher, 149 of 176 labelled final transcripts matched the complete expected action set. It recovered 39 of 53 expected covert rule hits and 28 of 41 vehicle rule hits with 0 false rule hits, including 0 triggers on 83 negative turns. One turn can contain both rules. This excludes the optional Gemini semantic fallback, which has its own [historical benchmark](evals.md#matcher). The offline corpus tests the application policy independent of each provider's transcription.

## Published rates

USD list prices checked 2026-12-07. The units differ. For a four-minute example with four minutes of billable input and 90 seconds of assistant output, the Gemini audio components sum to about $0.047. Four fully active GPT Live minutes cost $0.20 for the voice session. ElevenAgents lists $0.32 for four additional call minutes after the plan allowance. The example excludes text, tools, separate transcription, and other usage.

| Provider | Charging basis |
| --- | --- |
| Gemini Live | $0.005 per minute of input audio and $0.018 per minute of output audio on the paid tier. Text, image/video, and thinking are billed under the listed token rates. [Google pricing](https://aistudio.google.com/docs/pricing#gemini-4-live) |
| ElevenLabs | $0.08 per additional standard ElevenAgents call minute after the allowance, plus the Mini model's input, cached-input and output tokens. Concurrency burst uses a different rate. [ElevenAgents pricing](https://elevenlabs.io/pricing/agents), [Realtime model billing](https://elevenlabs.io/docs/eleven-agents/customization/realtime-models#pricing) |
| GPT Live | $0.05 per active minute and $0.02 per configured standby minute, billed per second. This integration does not configure standby. Realtime transcription, Responses and the cached farewell generation add usage. [OpenAI pricing](https://developers.openai.com/api/docs/pricing#audio), [Live usage and startup billing](https://developers.openai.com/api/docs/guides/voice-latency-cost) |

The lab uses synthetic English speech, simulated camera coverage and one network location. It gives evidence for the garage interaction and its latency. Human listener preference, multilingual behavior, echo and cabin acoustics, physical warning detection, carrier reliability and fleet scale need separate measurements.
