# Voice evaluation

The [three-provider comparison](voice-comparison.md) contains the live latency and behavior results, scoring notes and raw traces. Its December baseline used ElevenLabs **Mini**. The current demo defaults to **Max**. The Max release checks are listed in the comparison.

## Run the checks

Run the manual build in the [README](../README.md). For browser checks, run `pnpm exec playwright install chromium` or use Chromium installed at `/usr/bin/chromium`. Live commands use the server credentials. Browser comparison results are written to `evals/results/voice-comparison.local.json`.

| Command | Coverage |
| --- | --- |
| `pnpm test` | Server policy, camera geometry, call state, provider adapters and tools |
| `pnpm bench:voice --repetitions 3` | Three-provider Chrome walkthrough, decline, barge-in and dropped call |
| `pnpm bench:voice --modes arrival` | Arrival confirmation and goodbye playback |
| `pnpm e2e:companion` | Live Gemini offer, camera, handover and ending |
| `pnpm e2e:gpt-live` | Chromium with real WebRTC tracks and a mocked provider |
| `pnpm e2e:gpt-live --live` | Live GPT Live handover, camera delegation and ending |
| `pnpm exec vitest run apps/server/src/transcript-matcher.test.ts` | Offline regression tests for covert phrases and car commands |

## Earlier benchmarks

- The Gemini direct-audio suite passed **47 of 48** trials with a median **916 ms** from speech end to first audio packet. This packet measurement differs from the browser playback timing in the three-provider comparison.
- The recorded offline matcher found **36 of 50** expected covert actions and **28 of 41** expected car commands with **zero false triggers** on that corpus. The optional semantic fallback has separate results.
- The older text and direct-audio runners require a Git checkout to record the revision. The repository includes their [historical results](../evals/results/latest.json) and [prompt fixtures](agent-prompt.md#json-fixtures).
