# Night Companion

A voice companion for women arriving alone somewhere dark, built as a playable 3D demo. You are Lena, parking on level B2 at 23:47. The car sees the garage is dark and empty, and Mara offers to stay on the line. Say yes, get out, and walk to the lift while you talk. The car's cameras watch the aisle and Mara tells you calmly when someone approaches. Two secret phrases flash the lights or quietly alert a friend, without Mara giving anything away.

The garage, the car and its sensors are simulated. This branch uses OpenAI GPT-Live for live speech-to-speech by default.

![Reversing into bay E5 from the driver's seat](docs/screenshots/cockpit.jpg)

## Run it

You need Docker Compose v2.24+ (or Podman), Chromium, a microphone and internet.

```sh
docker compose up --build   # or: podman compose up --build
```

When the server is up, the terminal prints <http://localhost:8080/> on the same line as the listening message: click it, or open it in Chromium. The system check comes first: select **Allow microphone**, then **Continue**. Then select **Start** and, once the garage has loaded, press any key. **Play without voice** starts the garage simulation on its own.

For a background instance, use `docker compose up -d --build` and check `docker compose ps` for the healthy status. If port 8080 is taken, run `APP_PORT=8090 docker compose up -d --build` and open <http://localhost:8090/>. On a remote host, put the local Compose port behind an access-controlled HTTPS reverse proxy that supports WebSockets. The browser needs HTTPS for remote microphone access.

## Run with OpenAI GPT-Live

Set an authorized `OPENAI_API_KEY` in the ignored root `.env` or the server environment, then start the app as above. Mara uses native browser WebRTC audio, managed Responses for a consented memory or fresh camera observations, and a Decisions trigger that advises the server's interpretation of a finalized offer reply or arrival. The phone pickup, eight-metre warning and simulated safety phrases use the existing companion state. The browser plays the full goodbye before closing. Set `VOICE_PROVIDER=gemini` to run the submission provider.

The [GPT-Live architecture and evaluation](docs/gpt-live.md), [manual walkthrough](docs/manual-test.md#gpt-live), and [production runbook](docs/production.md) cover the OpenAI setup. The architecture and benchmark sections below describe the Gemini submission.

## Play: arrive at the garage

1. **Park.** The car drives in and parks itself in bay E5; stay seated until the park-assist panel confirms you are parked. The centre display shows the surround view. While it reverses, Mara asks whether she should call your phone and stay with you until you reach the lift: say **“That would be wonderful”**, **“Yes, please”** or press **Y**. With **“No thanks”** or **N** she says goodbye and hangs up. Her amber orb on the car's centre display shows when she listens or speaks.
2. **Pick up.** Your phone rings and the mouse is freed. Press **Y** or click **Answer** to pick up (**N** declines). Mara introduces herself and gives directions to the lift. If you're still seated, she tells you when you can step out. The centre display draws the route.
3. **Walk.** Once parked, press **E** or click **Exit the car**. **WASD** walks, **Shift** runs, **V** switches the camera. The radar and the car display show what the four car cameras can see. Pillars and parked cars block their view. Scroll the phone’s conversation history to read earlier turns. With mouse look active, use **Page Up** and **Page Down**. Once you are on the arrow to the lift, a man comes up the aisle behind you, then turns off to his car: Mara warns you, then corrects herself. He is scripted to catch up before the lift, however fast you walk. Mara gives one warning when the cameras see someone approaching from behind within eight metres.
4. **Talk.** Ask Mara anything, including a joke. **M** mutes, **H** hangs up. Say **“Turn on the lights”**, **“Turn them off again”** or **“Honk”** for the car.
5. **Look.** Ask **“Show me the cameras, who's out there?”** or name a side (“what does the front camera see?”). The car takes a still from that surround camera, marks the people it detected and puts it on your phone. Mara looks at the same still and describes it in one sentence. The cameras also report you: ask “Can you still see me?” and you appear boxed in blue as **You**. When the car warns you about someone approaching, the still of the camera that sees them appears on its own. **K** (or **Car cameras** on the phone, or “show me all the cameras”) shows all four cameras at once. **C** (or a click) opens the still full size.
6. **If something feels off,** say **“I really want some cookies”** to flash the lights and sound the horn like an alarm, or **“I'd love a cup of tea”** to alert a friend. The garage narrows to the left half, your phone still in view, and Anna's flat slides in on the right: you are Anna now, and **F** answers her phone (**X** declines). If she doesn't answer, Mom's phone rings at her house in Bonn. Mara confirms with “By the way, I was able to contact Anna.” Both wishes work in the same sentence. Say “I really want some cookies with a cup of tea” to trigger the car alarm and Anna’s call together.
7. **Arrive.** At the lift, tell Mara you made it, in any words, or say goodbye (or press **Enter**). She says good night and ends the call herself; the doors open, you step in and they close behind you.

**T** (or **Esc → Developer tools**) spawns people who walk or run up behind you, so you can hear Mara's warnings on demand. The server prints one log line per event.

## From the car to the lift

![Demo flow from the arrival offer to pickup, camera warnings, arrival and contact fallback](docs/walk-flow.svg)

¹ A lost call starts a 15-second reconnect window before contact alerts begin.

## How the voice agent works

![Overview of the browser, car services and Gemini](docs/overview.svg)

The detailed view follows one voice session from authentication through audio playback, camera updates and contact alerts.

![Speech-to-speech architecture](docs/architecture.svg)

- **One native audio model.** Gemini Live hears and speaks directly, without a separate speech-to-text or text-to-speech step. Barge-in flushes playback within about 200 ms.
- **The car speaks through Mara, not over her.** A camera detection of someone approaching from behind within eight metres becomes one `[ANNOUNCE]` event. Warnings wait for the speakers to pause and for Mara’s buffered voice to finish. The app checks the person’s latest position before speaking. A turn away gets a spoken update if Mara already gave a warning. Mara's prompt fixes the wording: distance, direction and movement first, never “danger” or “you're being followed”.
- **Safety-critical actions don't depend on the model.** The server matches final transcripts against the secret phrases and car commands, so the covert alert fires even if the model skips a tool call. Matching runs in three layers: near-exact wording, an offline intent check (a present wish plus the object or a synonym, no negation) and, for anything left, a 4-second Gemini Flash-Lite classification. A server-side watchdog escalates to friends after missed check-ins or a dropped call.
- **Cameras feed the conversation.** The four surround cameras drive the warnings, the radar and the car display, and Mara's `show_camera` tool: it renders a still from the chosen camera, draws boxes around detected people, shows it on the phone and sends the JPEG to Gemini Live, so Mara answers from what is actually in the picture.
- **Consent and call endings.** The server recognizes common replies to the offer immediately and asks Flash-Lite to interpret unfamiliar wording. An unclear reply leaves the offer open. When Mara ends the call, the server checks that the user really said so. Exact phrases pass at once; anything else goes to a Gemini Flash-Lite check (arrived, goodbye or neither), so “made it, good night” ends the call and “almost there” does not.
- **Locked sessions.** The browser receives a short-lived token with Mara's prompt and tools fixed, rendered from the user's profile and opted-in memories.

## Voice benchmark results

| Speech-to-speech benchmark (16 spoken scenarios × 3, `pnpm eval:s2s`) | Result |
| --- | ---: |
| Scenario passes (rules + judge) | **47 / 48** |
| Correct tool calls and phrase matches | 48 / 48 |
| Input word error rate | 0 % |
| End of speech → first audio, p50 / p90 | 916 / 1,724 ms |
| Barge-in → Mara stops, p50 | 211 ms |
| Warning dispatched → Mara starts speaking, p50 | 487 ms |
| Secret phrases and car commands recognised in 174 labelled transcripts (`evals/matcher.mjs --semantic`) | 50 / 50 phrases, 39 / 41 commands, 0 false triggers in the original benchmark |

The scenarios stream recorded speech at real time through the same Live setup the app uses. They cover the offer, casual declines, jokes, warnings, covert phrases, car controls, garage noise, fast quiet speech and user interruptions. The warning latency starts when the app sends the event and excludes time spent waiting for a pause. Prompt evals, the phrase-matcher corpus, browser latency and the remaining failures are in the [evaluation notes](docs/evals.md).

The unit tests and six live browser suites (`pnpm e2e:*`) cover the session flow, warnings, phrases, escalation, call drops, the parking path, camera line of sight and the camera still.

## Privacy and limits

The prototype infers nothing about gender. Gemini receives microphone audio, simulated observations and requested camera stills. The GPT-Live route sends audio and limited structured observations to OpenAI. Camera stills stay in the browser in GPT-Live mode. Memories are opt-in and deletable. On the free Gemini tier, Google may use inputs to improve its products, so use fictional details. Night Companion cannot judge real-world danger and does not replace emergency services (112).

The car is the [BMW Vision Neue Klasse](https://sketchfab.com/3d-models/bmw-vision-neue-klasse-1c95afb9d4544d70a75b764f965c1b5f) fan model by koelkastasbers (Sketchfab Free Standard licence), not official BMW data. The characters are Microsoft Rocketbox avatars (MIT). See the [credits](apps/web/public/models/CREDITS.md).
