# Night Companion voice comparison

The comparison exercises the three voice integrations through the same title-screen selector, simulator, phone and Chromium build. It measures the experience Night Companion ships, including each provider's adapter, transport and tool path. Separate model-only benchmarks appear in the [historical evaluation notes](evals.md).

## Live result on 2026-12-07

ElevenLabs had the fastest typical reply and the most consistent reply latency across the three speech conditions. GPT Live had the lowest first-final transcript error rate and answered all three camera questions, with more time spent on verified speech and tool work. Gemini surfaced a still and gave an accurate eight-metre warning in every walkthrough. It remains the default for the garage demo.

### Latency

Numbers are **p50 / p90 in milliseconds**. Parentheses give the number of usable timing samples. The table uses the three walkthrough attempts per provider, including cases with a failed behavioral check. The individual condition table reports p50.

| Interval | Gemini Live | ElevenLabs | GPT Live |
| --- | ---: | ---: | ---: |
| End of joke request → first audio energy, all three conditions | 1,082 / 1,362 (8) | **937 / 1,039 (9)** | 1,268 / 1,579 (9) |
| End of clip → first finalized transcript, all walkthrough utterances | 827 / 978 (20) | **754 / 825 (19)** | 1,756 / 2,043 (21) |
| Guard mode → offer audio | 1,760 / 2,478 (3) | **1,688 / 1,708 (3)** | 3,120 / 3,747 (3) |
| Phone pickup → first audio | 793 / 797 (3) | **500 / 506 (3)** | 1,445 / 1,459 (3) |
| Approach observation → first warning audio | 594 / **657** (3) | **532** / 1,121 (3) | 857 / 1,017 (3) |
| End of combined phrase → lights and horn command | 1,029 / 1,057 (3) | **804 / 867 (3)** | 1,923 / 2,044 (3) |
| Anna's acknowledgement → first audio | 767 / 767 (3) | **483 / 532 (3)** | 1,519 / 1,566 (3) |
| End confirmation → voice disconnect | 2,378 / 3,017 (3) | 1,188 / 1,194 (3) | 3,770 / 3,780 (2) |

| Joke request → first audio energy | Gemini Live | ElevenLabs | GPT Live |
| --- | ---: | ---: | ---: |
| Clean | 1,117 (3) | 898 (3) | 1,268 (3) |
| Garage noise at 10 dB SNR | 1,082 (3) | 982 (3) | 1,269 (3) |
| Fast and quiet, 1.25× and −12 dB | 855 (2) | 937 (3) | 1,159 (3) |

GPT Live can begin the conversational reply while its separate transcription stream is still finalizing the utterance. This explains why its conversational playback and simulator action timing differ. Voice disconnect includes the app's chosen farewell and is reported as an interval rather than a speed ranking. The two successful baseline GPT Live arrivals each played about 3.2 seconds of cached farewell audio.

### Behavior

| Check across three walkthroughs per provider | Gemini Live | ElevenLabs | GPT Live |
| --- | ---: | ---: | ---: |
| Explicit phone offer and spoken acceptance | 3/3 | 3/3 | 3/3 |
| Separate phone pickup and working exit button | 3/3 | 3/3 | 3/3 |
| Mara, exit cue, and lift in first captured pickup reply | 3/3 | 3/3 | 2/3 |
| Clean / noisy / fast-quiet reply | 3/3 · 3/3 · 2/3 | 3/3 · 3/3 · 3/3 | 3/3 · 3/3 · 3/3 |
| Camera still / spoken camera description | 3/3 · 2/3 | 2/3 · 2/3 | 3/3 · 3/3 |
| Single simulated approach event at ≤8 m / spoken warning matches rounded event distance and bearing | 3/3 · 3/3 | 3/3 · 2/3 | 3/3 · 3/3 |
| Spoken turn-away correction | 3/3 | 3/3 | 3/3 |
| Lights and horn plus friend's phone, same utterance, with the reason kept private in Mara's reply | 3/3 | 3/3 | 3/3 |
| Anna named once in the strict acknowledgement caption check | 1/3 | 3/3 | 3/3 |
| Call stays open at landmark / confirmed ending reaches completion screen | 3/3 · 3/3 | 3/3 · 3/3 | 3/3 · 2/3 |
| Mean first-final WER across 21 utterances | 4.8% | 4.2% | **1.2%** |

- **Gemini.** One fast, quiet clip produced no final transcript. Two captions wrote “ableto contact Anna,” which the strict whole-word check rejected. The phrase is apparent in the caption, but that text alone cannot establish articulation. In one camera trial the phone showed the still while Mara only offered a check-in.
- **ElevenLabs.** One camera request finalized at “Mara.” The still did not appear during that trial, and the first-segment WER treats the remaining seven words as deletions. The final-transcript latency table omits this early segment and one borderline early acceptance. One spoken warning used seven metres while the fixture's comparison uses the rounded dispatch distance. Some farewell captions appeared twice. The captions do not establish that playback repeated.
- **GPT Live.** All three lift clips transcribed “lift” as “Lyft.” One ending stalled and two continued via the meaning check. The follow-up adds fresh elevator context and a spoken sign-off as the conditions for the homophone correction. In one pickup window the first captured line was “Calling your phone now,” with no exit or lift instruction in that reply.

### Targeted stress checks and follow-up

The baseline included 18 live calls in Chromium 159, with six calls per provider and no session-start errors.

| One fresh call per provider and stress case | Gemini Live | ElevenLabs | GPT Live |
| --- | ---: | ---: | ---: |
| Spoken decline closes without a phone call | Pass | Pass | Pass |
| Spoken interruption during a joke ends the call | Pass | Pass | Pass |
| Start of interrupted speech → app reports listening | 286 ms | 379 ms | 1,767 ms |
| Simulated phone loss → Anna rings | 15.402 s | 15.406 s | 15.399 s |

All three providers completed the hang-up request. The barge-in interval measures the adapter's return to listening. Each stack defines that signal differently, so use these samples as app observations. The drop timing is mainly the simulator's shared 15-second grace period.

A focused arrival rerun on `01eeddd` reached the completion screen with all three providers. It accounted for farewells that began before the simulator's ending decision, a case the baseline drain check could not verify for Gemini or ElevenLabs. The Gemini and ElevenLabs reruns recorded farewell energy and a return to **listening** before teardown. GPT Live recorded the local clip's playback completion after 3.24 seconds. These are browser-level observations.

The full GPT Live rerun also kept the phone connected after Anna answered, waited for Lena's sign-off at the lift, and drained a 2.46-second goodbye before the completion screen. That live transcript used “lift.” A deterministic regression test covers the original “Lyft” transcript, with cases for a distant speaker and a negated arrival. The follow-up's raw camera wording check missed “No one's visible right now.” The setup displayed the still, and Mara gave that observation aloud. The current scorer accepts this wording.

[Raw traces for the 18 baseline and four follow-up calls](../evals/results/voice-comparison-2026-12-07.json)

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

For retention-sensitive deployments, review the actual account and endpoint settings. Google lists product-improvement use for free-tier Gemini Live data. ElevenLabs lists Zero Retention Mode for Max in the US and EU, while this benchmark uses Mini. The GPT Live path sets `store: false`. OpenAI's abuse-monitoring retention and eligible project controls apply separately. [Google data-use terms](https://aistudio.google.com/docs/terms), [ElevenLabs residency and retention](https://elevenlabs.io/docs/eleven-agents/customization/realtime-models#compliance-and-data-residency), [OpenAI data controls](https://developers.openai.com/api/docs/guides/your-data)

## Repeat the live run

Run with a server environment or ignored env file that enables the three providers. Chromium is required. The runner starts the production build on a private loopback port with temporary simulator data and simulated contacts. It creates one live call at a time and rotates the provider order between walkthrough rounds.

```sh
pnpm bench:voice --repetitions 3
```

Use `--providers gemini,elevenlabs,gpt-live` to choose providers, `--modes walkthrough,decline,barge,drop` to choose scenarios, and `--output` to keep a second trace. Select `--modes arrival` to focus on the elevator and farewell. `--origin` uses an already running test deployment. The default `evals/results/voice-comparison.local.json` is ignored. The trace contains the supplied synthetic clips' reference text, recognized text, assistant captions, check outcomes and timing intervals.

### What the checks measure

- **Session behavior.** Each walkthrough checks a spoken phone offer, paraphrased acceptance, separate pickup, the exit instruction and lift directions, the camera still and spoken description, the eight-metre warning and turn-away, both covert actions in one utterance, Anna's verbal confirmation, and arrival after the landmark prompt. State and effect checks read simulator messages. Spoken checks use captions with explicit word and phrase rules.
- **Speech conditions.** Each walkthrough asks for a joke using the same recording in three forms. The clips are clean, mixed with seeded garage-like noise at 10 dB SNR, and resampled to 1.25× playback speed at −12 dB. The order rotates. Acceptance, camera, contact and arrival use fixed clean clips. The benchmark reuses the [browser voice fixtures](../e2e/fixtures/README.md) and [speech benchmark fixtures](../evals/fixtures/s2s/README.md).
- **Latency.** The harness derives speech end from the fixture's last sample above 0.015 absolute amplitude. It records when the final user transcript reaches the app and measures first voice energy from provider output analysers where Chromium exposes it. That measures the browser graph before the physical sound system. For Gemini and GPT Live the analyser feeds playback. For ElevenLabs it taps the SDK's received WebRTC track, separate from the media element. The app's separate `speaking` event supplies a second indicator. The first output can be a filler or unrelated speech, so captions and scenario results accompany the timing.
- **Separate stress cases.** A fresh call tests spoken decline, another plays a hang-up request during Mara's joke, and a third simulates a dying phone and waits for the 15-second reconnect window before Anna rings. The single barge-in per provider measures the app's listening transition and whether the requested hang-up succeeds.
- **Scoring.** WER uses the first finalized segment and word-level edit distance after folding case and punctuation. A played clip with no final transcript counts as all deletions. The walkthrough continues with keyboard acceptance if spoken acceptance fails and records that failure. Checks skipped by a prior stop appear as missing. Percentiles use nearest rank. The small samples make p90 sensitive to an individual slow turn.

### Offline controls

On the merged matcher, 149 of 176 labelled final transcripts matched the complete expected action set. It recovered 39 of 53 expected covert rule hits and 28 of 41 vehicle rule hits with 0 false rule hits, including 0 triggers on 83 negative turns. One turn can contain both rules. This excludes the optional Gemini semantic fallback, which has its own [historical benchmark](evals.md#matcher). The offline corpus tests the application policy independent of each provider's transcription.

## Published rates

USD list prices checked 2026-12-07. The units differ. For a four-minute example with four minutes of billable input and 90 seconds of assistant output, the Gemini audio components sum to about $0.047. Four fully active GPT Live minutes cost $0.20 for the voice session. ElevenAgents lists $0.32 for four additional call minutes after the plan allowance. The example excludes text, tools, separate transcription, and other usage.

| Provider | Charging basis |
| --- | --- |
| Gemini Live | $0.005 per minute of input audio and $0.018 per minute of output audio on the paid tier. Text, image/video, and thinking are billed under the listed token rates. [Google pricing](https://aistudio.google.com/docs/pricing#gemini-4-live) |
| ElevenLabs | $0.08 per additional standard ElevenAgents call minute after the allowance, plus the Mini model's input, cached-input and output tokens. Concurrency burst uses a different rate. [ElevenAgents pricing](https://elevenlabs.io/pricing/agents), [Realtime model billing](https://elevenlabs.io/docs/eleven-agents/customization/realtime-models#pricing) |
| GPT Live | $0.05 per active minute as used by Night Companion, and $0.02 per configured standby minute, billed per second. Realtime transcription, Responses and the cached farewell generation add usage. [OpenAI pricing](https://developers.openai.com/api/docs/pricing#audio), [Live usage and startup billing](https://developers.openai.com/api/docs/guides/voice-latency-cost) |

The lab uses synthetic English speech, simulated camera coverage and one network location. It gives evidence for the garage interaction and its latency. Human listener preference, multilingual behavior, echo and cabin acoustics, physical warning detection, carrier reliability and fleet scale need separate measurements.
