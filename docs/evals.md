# Voice evaluation

The [three-provider comparison](voice-comparison.md) contains the live latency and behavior results, scoring notes and raw traces. Its December baseline used ElevenLabs **Mini**. The current demo defaults to **Max**. The Max release checks are listed in the comparison.

## Run the checks

| Command | Coverage |
| --- | --- |
| `pnpm test` | Server policy, camera geometry, call state, provider adapters and tools |
| `pnpm bench:voice --repetitions 3` | Three-provider Chrome walkthrough, decline, barge-in and dropped call |
| `pnpm bench:voice --modes arrival` | Arrival confirmation and goodbye playback |
| `pnpm e2e:companion` | Live Gemini offer, camera, handover and ending |
| `pnpm e2e:gpt-live` | Chromium with real WebRTC tracks and a mocked provider |
| `pnpm e2e:gpt-live --live` | Live GPT Live handover, camera delegation and ending |
| `pnpm eval:matcher` | Offline phrase and command matching on labelled transcripts |
| `pnpm eval:s2s` | Gemini speech fixtures including noise, quiet speech and interruptions |

Live commands require the relevant server credentials. The comparison runner records browser timing, synthetic transcripts and per-case outcomes. Benchmark recordings and timings describe this simulated garage and its fixed English speech fixtures.

## Earlier benchmarks

- The Gemini direct-audio suite passed **47 of 48** trials with a median **916 ms** from speech end to first audio packet. This packet measurement differs from the browser playback timing in the three-provider comparison.
- The merged offline matcher found **39 of 53** expected covert actions and **28 of 41** expected car commands with **zero false triggers** across **83** negative turns. The optional semantic fallback has separate results.
- Recorded prompt, matcher and browser runs are in [the historical results](../evals/results/latest.json). The [prompt fixture set](agent-prompt.md#json-fixtures) drives the older text evaluation.
