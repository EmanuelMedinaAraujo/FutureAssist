# Night Companion

Night Companion is an English-speaking in-car voice assistant for women arriving alone in a dark, empty parking garage. You play Lena, who parks her BMW on level B2 just before midnight. The car notices that the garage is dark and empty, and Mara offers to stay on the line. Say yes and a phone call appears. Get out, walk to the lift and talk to Mara on the way. She warns you when someone approaches and reacts to secret phrases. The garage, car cameras, vehicle and phone handover are simulated. The speech-to-speech call is live.

![Lena’s BMW parking on level B2 with the car-camera radar](docs/screenshots/garage-game.jpg)

## Quick start

You’ll need Docker with Compose v2.24 or newer, or Podman with a compatible Compose provider. Use a Chromium browser, a microphone, and an internet connection for live voice.

```sh
cp .env.example .env
# Put the provided key in GEMINI_API_KEY in .env.
docker compose up --build
```

With Podman, use `podman compose up --build`. Open <http://localhost:8080>, select **Allow microphone**, then **Start** when the checks pass. **Play without voice** opens the game while setup is incomplete.

Gemini Live is the default. To switch, set `VOICE_PROVIDER` and the matching key in `.env`, then recreate the container with `docker compose up --force-recreate` or the Podman equivalent.

## How to play

1. **Park.** You sit in the driver’s seat while the car drives past bay E5 and reverses in. The centre display switches to the surround view with parking guide lines. Press **Space** to skip. After the ignition is off, the car checks its cameras, and Mara asks whether you’d like company. Say **“Yes, please”** or press **Y**. Say **“No thanks”** or press **N** and she says goodbye and hangs up.
2. **Talk.** The phone appears with the call on the car speakers. Talk to Mara as you would on a real call.
3. **Walk.** Press **E** to get out. The call moves to the phone and the view switches to over the shoulder. Walk to the lift at the end of the aisle. The radar in the corner and the car’s display show what the four car cameras see. They only see people in their line of sight, since pillars and parked cars hide anyone behind them. A person who approaches turns red, and Mara tells you where they are.
4. **Arrive.** At the lift, say **“I'm at the lift, thanks”** or press **Enter** to end the call.

Secret phrases work at any time during the call. **“I really want some cookies”** flashes the lights and sounds the horn while Mara keeps chatting. **“I'd love a cup of tea”** quietly alerts your trusted contacts. Open **Esc → Friends’ phones** to see the alert and acknowledge it. If you stay silent through two of Mara’s check-ins, or the call drops for 15 seconds, the contacts are alerted too.

| Key | Action |
| --- | --- |
| **W** **A** **S** **D** or arrows | Walk and turn. With mouse look on, **A** and **D** step sideways. |
| **Shift** | Run |
| Click, or drag with the right mouse button | Mouse look. **Esc** releases the mouse. |
| **E** | Get out of the car |
| **V** | Switch between third-person and first-person views, including the driver’s seat |
| **Y** / **N** | Accept or decline Mara’s offer |
| **M** / **H** | Mute, or hang up the call. These work while the mouse is captured. |
| **Enter** | End the call at the lift |
| **Esc** | Menu: restart, camera, settings, friends’ phones, developer tools |

**Esc → Developer tools** opens a side panel. The game keeps running, so you can walk while you test. It has **Preview lights & horn**, **Simulate phone dying**, **Teleport to the lift**, and buttons that make Mara hear a test event, such as **Someone 15 m behind you**. Each button explains what Mara should do. The server prints one line per event to its terminal, so a playtest can be reconstructed afterwards: state changes, offer answers, transcripts, warnings, vehicle actions and alerts. Add `?quality=low` to the URL on slow machines or `?quality=high` to force reflections and bloom. Otherwise the game switches to low quality below 24 fps.

![Reversing into the bay from the driver’s seat, with the surround view on the centre display](docs/screenshots/cockpit.jpg)

The car is the [BMW Vision Neue Klasse](https://sketchfab.com/3d-models/bmw-vision-neue-klasse-1c95afb9d4544d70a75b764f965c1b5f) model by koelkastasbers, used under the Sketchfab Free Standard licence. It is a fan model, not official BMW data. The uploader states that it came from a game mod, so check its provenance before any public or commercial use. The characters are Microsoft Rocketbox avatars (MIT). See [model credits](apps/web/public/models/CREDITS.md). `pnpm assets:models`, `pnpm assets:bmw` (needs `SKETCHFAB_API_TOKEN`) and `pnpm assets:check` rebuild and check the models.

## Key technical decisions

| Decision | Why |
| --- | --- |
| Native speech-to-speech with Gemini Live | The Eleven Realtime Mini probe reached first audio in 639 ms after speech, compared with 2,147 ms in the Custom cascade turn that included a tool call. In a separate Gemini browser benchmark, median speech-end to final transcript was 550 ms and median action-result to first reply audio was 624 ms. These are different measurement intervals. [ElevenLabs spike](docs/voice-spike.md) · [Evaluation results](docs/evals.md#browser-latency) |
| Provider-neutral `VoiceProvider` | The browser uses one interface for calls, transcripts and announcements. Gemini uses a short-lived, scoped token and a WebSocket. The ElevenLabs and OpenAI adapters use WebRTC. |
| Server-side transcript matcher | Realtime models skipped some tool calls. The server matches final microphone transcripts against code phrases and car commands and deduplicates effects. Mara is instructed to confirm ordinary vehicle actions only after `[ACTION_RESULT]`. |
| Server-owned session and watchdog | The backend owns offer, handover, hangup and escalation state. Heartbeats, reconnect grace and missed check-ins drive the contact chain. |
| Simulated `PerceptionSource` | Four virtual surround cameras on the parked car derive detections from the game world. The interface lets a future on-device detector supply the same observations. |
| SQLite memory | Profiles, trusted contacts, phrases and recent sessions persist locally. Optional Gemini summaries use filtered caller text to save lighthearted conversation topics. |
| Telegram alerts | Simulated phones are always available. Linked contacts can receive a real Telegram message with an acknowledgement button, simulated map pin and optional voice briefing. [Telegram setup](docs/telegram-setup.md) |

```text
Voice provider  <── live audio ──>  Browser (3D garage game, phone)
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

- **181 unit tests** cover session transitions, offer answers, watchdog and escalation timing, warning queueing, camera line of sight, the parking path's clearance, transcript matching, adapters, and memory.
- **Six browser suites** use Chromium with a fake microphone and live Gemini. `e2e:voice` covers mic-to-reply, vehicle command, approach warning and hangup. `e2e:companion` covers the offer through confirmed arrival. `e2e:decline` covers saying no to the offer. `e2e:phrases` covers the cookies phrase. `e2e:escalation` covers the spoken alert, contact fallback and acknowledgement. `e2e:drop` covers disconnect and watchdog escalation.
- **Prompt evals (85 % pass, 100 % on end phrases, tool use and guardrails), matcher corpus (F1 0.83) and latency benchmark** report their methods, measurements and failure cases in the [evaluation notes](docs/evals.md). See the [manual test guide](docs/manual-test.md) for local checks and the [submission verifier](scripts/verify-submission.sh) for the ZIP smoke test.

From a Git checkout, `npx -y pnpm@10.34.9 package` archives the committed files into `dist-submission/`. To verify the ZIP with a key file and save screenshots, run `scripts/verify-submission.sh <zip> <env-file> <screenshot-directory>`.

## Privacy, safety and follow-ups

Mara uses the registered profile. The prototype performs no gender inference and sends structured simulated observations to the voice provider. In a production design, camera video would stay on-device. Settings let the user opt out of generating memories and delete saved topics.

Gemini receives microphone audio, session instructions and simulated observations. Use fictional details for demos. Google’s general unpaid terms permit product improvement and human review. Paid-service data terms apply in the EEA, UK and Switzerland even on unpaid quota. A judge-operated Gemini demo in those regions requires a billing-enabled API project. [Gemini API terms](https://aistudio.google.com/docs/terms) · [Gemini Live notes](docs/gemini-live-spike.md)

This prototype cannot assess real-world danger or replace emergency services. The handover stays in one browser. Planned work includes on-device camera perception and a licensed production BMW model.
