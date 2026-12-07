# Voice comparison

## Live baseline

The December benchmark used **Gemini 4 Live**, **Eleven Realtime v1 Mini** and **GPT Live 1.1** on the same simulated garage. The current demo uses **ElevenLabs Max**. Mini’s timing below describes the earlier configuration.

| Browser measurement, p50 / p90 | Gemini Live | ElevenLabs Mini | GPT Live |
| --- | ---: | ---: | ---: |
| Speech end to first reply audio | 1,082 / 1,362 ms | 937 / 1,039 ms | 1,268 / 1,579 ms |
| Audio end to first final transcript | 827 / 978 ms | 754 / 825 ms | 1,756 / 2,043 ms |
| Eight-metre event to warning audio | 594 / 657 ms | 532 / 1,121 ms | 857 / 1,017 ms |
| Combined phrase to lights and horn | 1,029 / 1,057 ms | 804 / 867 ms | 1,923 / 2,044 ms |
| Mean first-final word error rate | 4.8% | 4.2% | 1.2% |

There were three walkthroughs and one run each of decline, barge-in and simulated drop per provider. All three performed both covert actions in the same turn, respected a spoken decline and handled the simulated loss of a call. Gemini missed one fast, quiet clip. Mini split one camera request at “Mara.” GPT Live twice resolved “Lyft” through its meaning check and left one call open. The app now recognizes the homophone near the lift with a sign-off.

Timing ends at browser audio detection. The first transcript can be a short segment of the utterance. This synthetic English corpus covers clean, noisy and fast, quiet speech. With three walkthroughs, one slow turn can move the p90 considerably.

[Raw baseline and follow-up traces](../evals/results/voice-comparison-2026-12-07.json)

## Max release checks

ElevenLabs Max completed both release walks, triggered both covert actions and played one 2.49-second goodbye each time. Max split the camera fixture after “Mara,” so the benchmark now waits for the full question and answer before walking. In the rerun, Max described the still and warned that someone was eight metres behind the caller. It repeated Anna’s acknowledgement in that run.

Gemini and GPT Live both reached the completion screen in focused live arrival runs after the ending changes. Gemini played the browser clip for 2.49 seconds and GPT Live recorded 3.14 seconds of farewell playback.

## Architecture and pricing

| Provider | Deployment trade-off | Published USD rates |
| --- | --- | --- |
| Gemini Live | Native audio and optional camera JPEGs. Server authorizes actions from final speech. | Paid audio at $0.005/min input and $0.018/min output. Text, vision and thinking have token rates. [Google pricing](https://aistudio.google.com/docs/pricing#gemini-4-live) |
| ElevenLabs Max | Managed WebRTC agent with recognition, reasoning and voice synthesis. Max is designed for complex instructions and tool calls. | $0.08/additional standard call minute on ElevenAgents, plus model tokens. [ElevenAgents pricing](https://elevenlabs.io/pricing/agents) · [Realtime models](https://elevenlabs.io/docs/eleven-agents/customization/realtime-models) |
| GPT Live | WebRTC audio with separate verified transcription, sideband controls and managed camera or memory delegation. | $0.05/active minute. Transcription, Responses and farewell rendering add usage. [OpenAI pricing](https://developers.openai.com/api/docs/pricing#audio) |

Review provider data settings for a shared deployment. Google lists product-improvement use for its free Gemini tier. ElevenLabs lists Zero Retention Mode for Max in eligible US and EU environments. OpenAI configures abuse-monitoring retention separately from Live application state. [Google terms](https://aistudio.google.com/docs/terms) · [ElevenLabs retention](https://elevenlabs.io/docs/eleven-agents/customization/realtime-models#compliance-and-data-residency) · [OpenAI data controls](https://developers.openai.com/api/docs/guides/your-data)

[Provider diagrams](architecture.md) · [Commands and coverage](evals.md)
