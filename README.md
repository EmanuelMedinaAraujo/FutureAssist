# Night Companion

Night Companion is an English-speaking in-car voice assistant for women arriving alone in a dark, empty parking garage. Before the driver steps out, Mara shows the surroundings and offers to stay on the line. During the walk, she can call out an approaching pedestrian’s distance and direction, keep up a conversation, and respond to discreet phrases that flash the car’s lights or alert a trusted contact. The garage, surround cameras, vehicle, and phone handover are simulated. The speech-to-speech call is live.

![Night Companion’s garage overview with the surround view, Mara, and the companion phone](docs/screenshots/garage-orbit.png)

## Quick start

You’ll need Docker with Compose v2.24 or newer, or Podman with a compatible Compose provider. Use a Chromium browser, a microphone, and an internet connection for live voice.

```sh
cp .env.example .env
# Put the provided key in GEMINI_API_KEY in .env.
docker compose up --build
```

With Podman, use `podman compose up --build`. Open <http://localhost:8080>, select **Allow microphone**, then **Start** when the checks pass. **Enter garage demo** opens the dashboard while setup is incomplete. You can explore the garage and its controls with that shortcut.

Gemini Live is the default. To switch, set `VOICE_PROVIDER` and the matching key in `.env`, then recreate the container with `docker compose up --force-recreate` or the Podman equivalent.

## 60-second walkthrough

1. After **Start**, press **D** to open **Demo controls**. Under **Timeline**, select **S2 · Companion walk**, click **Play**, then close the drawer. The car parks and switches to Guard Mode. S1 shows the same arrival as a standalone timeline.
2. Say **“Yes please, stay with me”** when Mara offers. The driver door opens on the timeline and the call moves to the phone mockup. Listen for the warning when a pedestrian approaches.
3. Say **“I really want some cookies”** to flash the lights and sound the horn while Mara keeps up the conversation. At the elevator, say **“I'm at the elevator, thanks”** to end the call.
4. For the alert demo, start another walk and say **“I'd love a cup of tea”**. Open **D → Show friends’ phones** to see who is alerted. Let the first contact time out, then acknowledge on the second phone. For the drop demo, play **S5** or choose **Simulate phone dying** during a walk. Each escalation wait takes 15 seconds.

| Scenario | Simulated camera information | What to look for |
| --- | --- | --- |
| S1 · Late arrival | Yes, scene light and exterior person count | Park and ignition-off trigger a dark-and-alone assessment. Guard Mode shows the surrounding area and Mara offers company. |
| S2 · Companion walk | Yes, pedestrian distance, bearing and movement | The call moves to the phone mockup as the driver exits. Mara warns about an approach in pedestrian-relative terms. |
| S3 · Discreet deterrent | Phrase trigger | The cookie phrase flashes the simulated lights and sounds the simulated horn. The S3 timeline also offers **Preview lights & horn**. |
| S4 · Alert a friend | Phrase trigger | The tea phrase starts the contact chain. An acknowledgement can prompt a private line from Mara. |
| S5 · Dropped call | Connection trigger | The watchdog gives the call 15 seconds to reconnect, then alerts contacts with the last known simulated location. |
| S6 · Elevator arrival | Simulated position | Mara can mention the elevator. The caller’s confirmation ends the call. With memory enabled, suitable conversation topics can be saved for next time. |

## Key technical decisions

| Decision | Why |
| --- | --- |
| Native speech-to-speech with Gemini Live | The Eleven Realtime Mini probe reached first audio in 639 ms after speech, compared with 2,147 ms in the Custom cascade turn that included a tool call. In a separate Gemini browser benchmark, median speech-end to final transcript was 550 ms and median action-result to first reply audio was 624 ms. These are different measurement intervals. [ElevenLabs spike](docs/voice-spike.md) · [Evaluation results](docs/evals.md#browser-latency) |
| Provider-neutral `VoiceProvider` | The browser uses one interface for calls, transcripts and announcements. Gemini uses a short-lived, scoped token and a WebSocket. The ElevenLabs and OpenAI adapters use WebRTC. |
| Server-side transcript matcher | Realtime models skipped some tool calls. The server matches final microphone transcripts against code phrases and car commands and deduplicates effects. Mara is instructed to confirm ordinary vehicle actions only after `[ACTION_RESULT]`. |
| Server-owned session and watchdog | The backend owns offer, handover, hangup and escalation state. Heartbeats, reconnect grace and missed check-ins drive the contact chain. |
| Simulated `PerceptionSource` | Four virtual surround cameras derive detections from the 3D scene. The interface lets a future on-device detector supply the same observations. |
| SQLite memory | Profiles, trusted contacts, phrases and recent sessions persist locally. Optional Gemini summaries use filtered caller text to save lighthearted conversation topics. |
| Telegram alerts | Simulated phones are always available. Linked contacts can receive a real Telegram message with an acknowledgement button, simulated map pin and optional voice briefing. [Telegram setup](docs/telegram-setup.md) |

```text
Voice provider  <── live audio ──>  Browser (car display, garage, phone)
                                    PerceptionSource → observations
                                                 │
                            HTTP + WebSocket     │     transcripts, heartbeats,
                            short-lived tokens   │     events and action results
                                                 ▼
                           Fastify · session/watchdog · phrase matcher
                                  │                         │
                               SQLite           simulated phones / Telegram
```

## Configuration

| Variable | Purpose |
| --- | --- |
| `VOICE_PROVIDER` | `gemini` (default), `elevenlabs`, or `openai`. |
| `GEMINI_API_KEY` | Live voice with Gemini. Also enables memory summaries and Telegram voice briefings. |
| `GEMINI_LIVE_MODEL`, `GEMINI_VOICE` | Default to `gemini-4-live` and `Sulafat`. |
| `ELEVENLABS_API_KEY` | Agents read/write and Voices read access for the ElevenLabs adapter. |
| `ELEVENLABS_REALTIME_MODEL`, `ELEVENLABS_VOICE_ID` | Default to `eleven_realtime_v1_mini` and Sarah. |
| `OPENAI_API_KEY` | OpenAI Realtime credential. |
| `TELEGRAM_BOT_TOKEN` | Optional real alerts for linked contacts. |
| `PORT` | Local server port, default `8080`. Compose fixes the container port and host mapping at `8080`. |

## How we test it

- **137 unit tests** cover session transitions, watchdog and escalation timing, perception, transcript matching, adapters, and memory.
- **Four browser suites** use Chromium with a fake microphone. `e2e:voice` covers mic-to-reply, vehicle command, approach warning and hangup. `e2e:companion` covers the offer through confirmed arrival. `e2e:escalation` covers the spoken alert, contact fallback and acknowledgement. `e2e:drop` covers disconnect and watchdog escalation.
- **Prompt evals (85 % pass, 100 % on end phrases, tool use and guardrails), matcher corpus (F1 0.83) and latency benchmark** report their methods, measurements and failure cases in the [evaluation notes](docs/evals.md). See the [manual test guide](docs/manual-test.md) for local checks and the [submission verifier](scripts/verify-submission.sh) for the ZIP smoke test.

From a Git checkout, `npx -y pnpm@10.34.9 package` archives the committed files into `dist-submission/`. To verify the ZIP with a key file and save screenshots, run `scripts/verify-submission.sh <zip> <env-file> <screenshot-directory>`.

## Privacy, safety and follow-ups

Mara uses the registered profile. The prototype performs no gender inference and sends structured simulated observations to the voice provider. In a production design, camera video would stay on-device. Settings let the user opt out of generating memories and delete saved topics.

Gemini receives microphone audio, session instructions and simulated observations. Use fictional details for demos. Google’s general unpaid terms permit product improvement and human review. Paid-service data terms apply in the EEA, UK and Switzerland even on unpaid quota. A judge-operated Gemini demo in those regions requires a billing-enabled API project. [Gemini API terms](https://aistudio.google.com/docs/terms) · [Gemini Live notes](docs/gemini-live-spike.md)

This prototype cannot assess real-world danger or replace emergency services. The handover stays in one browser. Planned work includes on-device camera perception and more immersive garage lighting, characters and camera motion.
