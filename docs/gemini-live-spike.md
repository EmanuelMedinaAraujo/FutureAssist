# Gemini Live for Mara

**Use Gemini 4 Live as a free provider for developer-only evaluations in Germany. Keep Eleven Realtime v1 Mini for the hackathon demo.** Google released the stable conversational model `gemini-4-live` on 2 December 2026. Its Developer API offers free audio input and output. Germany is supported, and an adult developer building a professional prototype can run private tests. **As soon as a German judge, teammate or other EEA user gets to operate the client, the API project must have active Cloud Billing.** The same rule covers Switzerland and the UK. The restriction turns on making the client available, even if admission is free or only one judge tries it. [Model][model] · [Regions][regions] · [Additional Terms, use restrictions and Paid Services][terms]

Checked **5 December 2026**. The project dotenv file had no Gemini key. All Gemini capabilities below are documented. There are no Gemini measurements from this workspace. The Eleven baseline is a measured 638 ms from end of synthetic speech to final microphone transcript and 639 ms to first audio packet on one Mini turn. [Existing probe and provider contract](voice-spike.md)

## Browser implementation

The subsequent integration verified `gemini-4-live` with a Gemini key and a fake microphone in Chromium. Set `VOICE_PROVIDER=gemini` or run `pnpm e2e:voice`. The adapter uses the constrained v1beta WebSocket and a token locked to the server-rendered prompt, voice and tool declarations. The browser streams 20 ms frames of 16 kHz PCM16 from an AudioWorklet and schedules 24 kHz PCM16 playback with a 60 ms buffer. It flushes scheduled playback on an interruption.

The browser assembles committed input transcription chunks through Gemini's `ACTIVITY_END` event, with a short grace period for late text. Older models without that event use a pause after the last input transcription chunk. Only final microphone turns go to the matcher. Low and medium announcements wait for a speech and playback pause, and high announcements dispatch immediately. Automatic socket rollover and session resumption are outside this implementation.

## Which account can cover the cost?

| What the student has | What it covers |
|---|---|
| German Google AI Plus student offer | Google One advertises 12 months of Plus for eligible students and a discounted Pro upgrade. Plus expands consumer features such as the Gemini app. Speaking to Gemini Live there supplies neither an API credential nor a monthly Developer API credit. A developer can create a separate AI Studio project/key for the API free tier without buying Plus. [German plan comparison][plans] · [Student offer terms][student] · [API billing][billing] |
| Eligible personal Google AI Pro | Pro includes **US$10/month** in Google Developer Program Cloud credit, usable for the Gemini API. Link the account to a developer profile, claim the benefit and apply it to the billing account behind the API project. The plan also advertises higher limits in parts of AI Studio. Those interactive limits and consumer AI credits are separate from API project quota. A family member's shared plan does not convey the developer benefit. The student's actual tier, grant and remaining balance are unverified. [German plan comparison][plans] · [Developer benefits and redemption][benefits] · [Google One eligibility][pro] |
| Billing-linked project with a credit | Qualifies as a Paid Service. Eligible credit can offset usage, including a judge-operated demo. With **Prepay**, Google may require an initial **$5 or local equivalent** and a positive prepaid balance before promotional credits apply. Eligible promotional credit is consumed first. A covered bill can still require an upfront payment. [Developer billing FAQ][creditfaq] · [Gemini billing][billing] |
| University Cloud education coupon | Faculty can distribute course-specific Cloud Billing credit. Google gives $50/student as an example. Check the course's permitted uses, linked billing account and eligible SKUs before budgeting it for this hackathon or Vertex AI. The student program's 200 Google Skills credits buy learning labs. No course grant or applicable Live SKU was verified for this student. [Education grants][edu] · [Student learning credits][labs] |
| New Google Cloud trial | The $300 Welcome credit excludes Gemini API / AI Studio. It also excludes Gemini platform (formerly Vertex AI) for accounts signing up for a trial or upgrading to paid on or after **16 November 2026**. A new December signup cannot fund either route with that grant. [Cloud Free Program restrictions][cloudtrial] · [Gemini billing FAQ][billing] |

**Privacy text for the README.** “Mara sends microphone audio, session instructions and simulated observations to Google for speech processing. In Germany the Gemini API’s paid-service data terms apply even to unpaid quota. Google says it does not use these inputs or responses for general product improvement. Google retains specified prompts, context and outputs for 55 days for abuse monitoring and legal obligations. Authorized personnel may review flagged content.” The retention page does not specify a separate raw-audio retention interval. Outside the EEA, UK and Switzerland, the general unpaid-service terms allow product improvement and human review of inputs and outputs, and instruct developers to keep personal or confidential material out. Use fictional names and observations for evals. [Regional data terms][terms] · [Abuse monitoring][abuse]

This assessment covers the adult, simulated hackathon scenarios in the plan. Google's API terms prohibit use where API use or failure could cause personal injury or death. The additional terms limit use to professional/business development and exclude clients directed at or likely to be accessed by under-18s. A real distress-response system with people relying on Mara to protect them falls outside this recommendation. [Google APIs Terms §4(a)(7)][apiterms] · [Gemini Additional Terms][terms]

## Free limits and paid costs

| Developer API model | Free input/output | Free RPM | Free input TPM | Free RPD | Sessions/day, concurrent sessions and audio minutes/day |
|---|---|---:|---:|---:|---|
| `gemini-4-live` | Yes | Not set | **65,000** | Not set | Google publishes no number for these three metrics in the model's quota table. Project-specific admission/capacity is unverified. |
| `gemini-4-live-translate` | Yes | Not set | 20,000 | Not set | No model-specific figures published there. Translation only. |
| `gemini-3.8-live`, `gemini-3.8-live-extended-thinking`, `gemini-3.1-flash-live-preview`, `gemini-2.5-flash-native-audio-preview-12-2025` | Yes, each listed | Unverified | Unverified | Unverified | Check the selected model and project in AI Studio. |

Google applies quotas per project across keys. “Not set” is Google's entry for that dimension. Capacity can vary. The 15-minute uncompressed audio session limit below is a session lifetime, not a bucket of daily minutes. For `gemini-4-live`, paid Tiers 1, 2 and 3 list 250,000, 600,000 and 15,000,000 TPM respectively. [Model-specific rate limits][rates] · [Project's active limits][dashboard] · [Free and paid pricing][pricing]

| Model | Paid audio input | Paid audio output | Paid text input / output |
|---|---|---|---|
| 4 Live, both 3.8 Live models, 3.1 Flash Live Preview | $3/M tokens, Google quotes ~$0.005/min | $12/M tokens, ~$0.018/min | $0.75 / $4.50 per M tokens |
| 2.5 Flash Native Audio preview | $3/M tokens | $12/M tokens | $0.50 / $2 per M tokens |
| 4 Live Translate | $3.50/M tokens, ~$0.0053/min | $21/M tokens, ~$0.0315/min | Translation SKU |

One new minute of caller audio plus one new minute of Mara audio costs about **$0.023 in audio tokens before history and transcripts** on 4 Live. Google charges active conversation history again on every turn, including retained audio, and charges generated input/output transcription text at the text output rate. A long back-and-forth can cost substantially more than the headline minute rates. Compare with the project's estimate of ~230 ElevenLabs credits per connected minute using actual turn usage and the team's credit price. No fixed USD conversion or “minutes per $10” follows from those numbers. [Prices][pricing] · [Live billing and compression][cost]

## Capability matrix

The columns are modes of the **same** `gemini-4-live` model ID. Use the default mode for Mara. `gemini-4-live-translate` is the other new release: it translates speech, takes audio input, and lacks function calling. [Conversational model][model] · [Translation model][translate]

| Feature | Gemini 4 Live, default / MINIMAL | Gemini 4 Live, LOW / MEDIUM / HIGH |
|---|---|---|
| Speech in → speech out | Yes, native audio. Google reports 0.39 s to first audio on Big Bench Audio with HIGH. Default-mode latency on Mara is unmeasured. [Benchmark][bench] | Yes, can speak while reasoning in the background. [Thinking][think] |
| Client-side function tools | Yes, blocking or non-blocking, with result scheduling. [Tools][tools] | Yes, non-blocking only. Result scheduling unavailable. [Tools][tools] |
| Background context, no immediate reply | Yes, append a structured turn with `turnComplete: false`. Defer while Mara is speaking. Recall unmeasured. [Session guide][session] · [Wire reference][wire] | Same. Track outstanding background work when deciding if idle. [Thinking][think] |
| Inject text to make the agent speak | Yes, `turnComplete: true` requests generation with AUDIO configured. Timing, precise wording and audible delivery unverified. [Incremental updates][cap] | Same. A completed turn can leave reasoning active. [Thinking][think] |
| Tentative user transcript while talking | Partial. Wire schema defines `interimInputTranscription`. Cadence and actual delivery on this conversational model are unverified. [Wire reference][wire] | Same |
| Final user transcript during call | Yes, `inputAudioTranscription: {}` enables `serverContent.inputTranscription`. It can arrive independently of the reply. Phrase completion latency unmeasured. [Wire reference][wire] | Same |
| Agent response text | Yes, `outputAudioTranscription: {}` enables `outputTranscription` alongside audio. [Wire reference][wire] | Same. Thought summaries are separate. [Thinking][think] |
| Interruption / barge-in | Yes, automatic VAD interrupts generation. Client discards queued audio on `interrupted`. [VAD][cap] | Same |
| Per-session system prompt and first message | Partial. Supply `systemInstruction` at setup, then explicitly request the greeting. [Setup][raw] | Same |
| Variables in prompt and greeting | Partial. Render `session.variables` in the app before sending either string. [Setup][raw] | Same |
| Model-directed end of call | Partial. Declare `end_call`, dispatch locally and close the session. [Tool flow][tools] | Same with a non-blocking declaration |
| Hosted post-call analysis summary | No managed ElevenAgents-style call analysis documented. The app persists transcripts and can request a separate summary. [Live reference][wire] | Same |
| Browser WebRTC / WebSocket | Yes, direct **WebSocket** with backend-minted ephemeral credentials. Browser implements microphone capture, resampling, playback and queue flushing. [WebSocket setup][raw] · [Tokens][auth] | Same |

**Earlier conversational options.** Google's migration target for both 3.8 IDs is 4 Live. The documented native-audio predecessors retain the common audio, text-turn, transcription and interruption primitives. Their differences matter if someone changes the model string. [Model comparison][cap] · [Tool comparison][tools] · [Retirement dates][retire]

| Alternative | Tools | Proactive audio / affective dialogue | Voices and lifecycle |
|---|---|---|---|
| `gemini-3.8-live` | Blocking and non-blocking, scheduling | Always on / unavailable | 30 presets, no announced shutdown |
| `gemini-3.8-live-extended-thinking` | Non-blocking only, no scheduling | Always on / unavailable | 30 presets, check `interactionStatus`, no announced shutdown |
| `gemini-3.1-flash-live-preview` | Synchronous only | Unavailable / unavailable | 30 presets, preview, no announced shutdown |
| `gemini-2.5-flash-native-audio-preview-12-2025` | Blocking and non-blocking | Configurable / supported | 30 presets, automatic language selection, shutdown scheduled 31 March 2027 |

The older half-cascade `gemini-live-2.5-flash-preview` and `gemini-2.0-flash-live-001` were shut down in December 2025. The companion capability of interest on 4 Live is **native** audio. Its permanently enabled proactive audio lets the model ignore irrelevant ambient speech. It does not schedule an app warning. Proactive video is optional and off by default. Keep the simulation's approach event as the trigger. 4 Live has no affective-dialogue toggle. [Model history][retire] · [Capabilities][cap]

## Mapping the VoiceProvider contract

| Operation / event | Gemini adapter |
|---|---|
| `connect(session)` | Server authenticates the app user, calls `ai.authTokens.create({config:{uses:1, liveConnectConstraints:{model, config}}})` with its API key and returns only `token.name`. Browser constructs `new GoogleGenAI({apiKey: token.name, httpOptions:{apiVersion:'v1beta'}})`, awaits `ai.live.connect({model, config, callbacks})` and waits for `setupComplete` before sending content. Default start window 1 min, credential expiry 30 min. Raw browser endpoint is `BidiGenerateContentConstrained?access_token=…`. Google's published JS SDK was **@google/genai 3.7.0**. [Tokens][auth] · [Socket paths][raw] · [SDK example][sdk] · [Published package][pkg] |
| Prompt, greeting and tools | Render the prompt and greeting variables locally. Set `systemInstruction`, `responseModalities:['AUDIO']` and `tools:[{functionDeclarations:[…]}]` in SDK config. Specify `behavior` per declaration. Request the rendered greeting once after setup if nonempty, and keep it out of the microphone stream. For English, the 2,000+ presets include Kore, or use the default Zephyr, with `speechConfig.languageCode` such as `en-US` or `en-GB`. [Capabilities][cap] · [Tools][tools] |
| `toolCall` | For each `toolCall.functionCalls[]`, emit `{id,name,args}`, validate args, run the matching handler once and call `sendToolResponse({functionResponses:[{id,name,response:{result}}]})`. Cancel pending work on `toolCallCancellation.ids`. Default/MINIMAL supports non-blocking result scheduling of `SILENT`, `WHEN_IDLE` or `INTERRUPT`. Correlate with a real outstanding call. Keep server phrase-matcher actions idempotent even if the model requests the same effect. [Tool flow][tools] · [Wire messages][raw] |
| `injectContext(text)` | Use `sendClientContent({turns:[{role:'user',parts:[{text}]}],turnComplete:false})`. Mark the text as an app observation. The wire reference warns client content can interrupt current generation, so buffer quiet updates until a pause. Ordering between structured content and simultaneous realtime media is best effort. For a true change of instructions/tools, 4 Live also supports `sendContextUpdate` to replace the supplied fields. [Session updates][session] · [Wire semantics][wire] |
| `announce(text, urgency)` | Include the observation and requested wording in one explicit app-origin turn with `turnComplete:true`. A normal warning waits for a pause. For urgent, discard pending local playback and dispatch immediately, handling interruption of the previous turn. Resolve the promise on dispatch. Measure first new audio and playback separately. Neither proactive audio nor a silent tool result guarantees an audible warning. [Incremental updates and interruption][cap] · [Wire semantics][wire] |
| `userTranscript` | Enable input ASR. Attach a local microphone turn ID, update tentative text from `interimInputTranscription` when present, and assemble `inputTranscription` chunks. The JS type exposes optional `finished`; the public wire schema lists text/language/offsets without promising this marker. Verify segment/turn boundaries with recorded events before mapping `final:true`. Do not infer input completion from output `turnComplete`. Route only mic-derived text to the deterministic server matcher, deduplicate once per turn, and exclude injected text, model output and tool payloads. If the integrated stream misses the deadline, a parallel `gemini-3.5-transcribe-live` session explicitly documents partials and finalized segments. [Wire reference][wire] · [JS type definitions][types] · [Dedicated transcription][asr] |
| `agentTranscript`, `state`, `error` | Handle every part in each message, including audio and output transcript together. Assign local reply IDs. On interruption stop queued playback, mark text beyond the played audio as cut off, and suppress canceled tool work. Emit connecting during setup/reconnect, listening after setup or playback drain, speaking on actual playback, ended on definitive close. Distinguish invalid setup/authentication from transient transport or capacity errors. At higher thinking levels also inspect `interactionStatus` for `IDLE`. [Wire events][wire] · [Thinking lifecycle][think] |
| `end()` | Mark intentional local end, stop mic tracks and playback, close the SDK session with `session.close()`, and release audio resources. During an unexpected close keep the app's 15-second reconnect/watchdog path. A model tool or socket close alone cannot mark the user safely arrived. [SDK][sdk] · [Session lifecycle][session] |

**Browser SDK version caveat.** Google's current token guide and raw WebSocket guide both specify v1beta. The published 3.7.0 SDK still emits a v1alpha-only warning for ephemeral tokens, then constructs the constrained WebSocket URL using the configured version. The browser handshake remains unverified. The documented raw v1beta constrained endpoint is available to test independently of that SDK warning. [Token guide][auth] · [Raw endpoint][raw] · [3.7.0 implementation][impl]

**Audio and reconnects.** Send mono little-endian PCM16, preferably 16 kHz, in `realtimeInput.audio` with `mimeType:'audio/pcm;rate=16000'`. Play returned PCM16 at **24 kHz**. Automatic VAD is the default. With automatic VAD, `audioStreamEnd:true` flushes a paused/stopped mic. With manual VAD, disable automatic detection and send `activityStart` / `activityEnd`. A connection lasts about **10 minutes**. Without compression an audio-only session lasts **15 minutes**, or **2 minutes** with video. Enable `contextWindowCompression.slidingWindow` for longer sessions, and `sessionResumption:{}` for socket rollover. Save the latest resumable `newHandle`, reconnect on `goAway` using `sessionResumption.handle`, and refresh credentials on expiry. Google gives a resumption handle up to **2 hours** after the last termination. The model accepts 131,072 input tokens. Keep current hazard state, phrase cooldowns and the watchdog in the app because older dialogue can leave the sliding window. [Formats and VAD][cap] · [Session management][session] · [Token renewal][auth] · [Model limits][model]

## Probe and promotion criteria

Run `node spikes/voice/gemini-live-probe.mjs` from the project root. With a key, the probe makes one Gemini Flash-Lite TTS request for the exact English fixture and opens one short 4 Live WebSocket. Both models have free-tier listings. Paid projects incur the corresponding charges. It sends context with an 800 ms observation window, requests the cookie phrase by text, then streams the synthesized phrase in paced 20 ms frames and marks the audio stream end. Its JSON lines show session/phase times, input and output transcripts, first audio, validated simulated tool requests and turn completion. `fromClipEndMs` is relative to the paced clip end, so negative values identify arrivals during speech. The blocking tool makes the two probe turns easier to attribute. Production code should separately test non-blocking calls. [Probe](../spikes/voice/gemini-live-probe.mjs) · [TTS format][tts] · [TTS price][pricing]

**Before switching the main provider**, repeat the same clip and a noisier browser-mic turn, checking phrase correctness and when the final becomes actionable. Exercise a warning during playback, check that the listener hears the current direction and distance, and test reconnect across a socket rollover. Mini already has a measured local phrase/first-audio result and working barge-in, though its silent context recall was inconsistent. Gemini can save ElevenLabs minutes during private development immediately once a developer key is available. The integration decision depends on those missing measurements and a billing-linked project for user-operated demos. [Eleven baseline](voice-spike.md)

[model]: https://ai.google.dev/gemini-api/docs/models/gemini-4-live
[translate]: https://ai.google.dev/gemini-api/docs/models/gemini-4-live-translate
[regions]: https://ai.google.dev/gemini-api/docs/available-regions
[terms]: https://ai.google.dev/gemini-api/terms
[apiterms]: https://developers.google.com/terms#a_api_prohibitions
[plans]: https://one.google.com/intl/de_de/about/google-ai-plans/
[student]: https://one.google.com/offer/studentoffer8?hl=en-GB
[pro]: https://support.google.com/googleone/answer/14534406?hl=en
[benefits]: https://developers.google.com/profile/help/benefits
[creditfaq]: https://developers.google.com/profile/help/faq#gemini-api-billing
[billing]: https://ai.google.dev/gemini-api/docs/billing
[edu]: https://docs.cloud.google.com/billing/docs/how-to/edu-grants
[labs]: https://cloud.google.com/edu/students
[cloudtrial]: https://docs.cloud.google.com/free/docs/free-cloud-features#free-trial
[abuse]: https://ai.google.dev/gemini-api/docs/usage-policies
[rates]: https://aistudio.google.com/docs/rate-limits#gemini-4-live
[dashboard]: https://aistudio.google.com/rate-limit
[pricing]: https://ai.google.dev/gemini-api/docs/pricing
[cost]: https://aistudio.google.com/docs/live-api/best-practices#pricing-billing
[bench]: https://deepmind.google/models/gemini-audio/live-dialogue/
[think]: https://aistudio.google.com/docs/live-api/thinking
[tools]: https://aistudio.google.com/docs/live-api/tools
[session]: https://aistudio.google.com/docs/live-api/session-management
[wire]: https://aistudio.google.com/api-reference/live
[cap]: https://aistudio.google.com/docs/live-api/capabilities
[raw]: https://aistudio.google.com/docs/live-api/get-started-websocket
[auth]: https://aistudio.google.com/docs/live-api/ephemeral-tokens
[retire]: https://ai.google.dev/gemini-api/docs/deprecations#live-api-models
[sdk]: https://aistudio.google.com/docs/live-api/get-started-sdk
[pkg]: https://www.npmjs.com/package/@google/genai/v/3.7.0
[impl]: https://unpkg.com/@google/genai@3.7.0/dist/index.mjs
[types]: https://unpkg.com/@google/genai@3.7.0/dist/genai.d.ts
[asr]: https://aistudio.google.com/docs/live-api/live-transcribe#interim-transcriptions
[tts]: https://aistudio.google.com/docs/speech-generation#audio-output-formats
