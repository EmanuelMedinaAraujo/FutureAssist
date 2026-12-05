# Night Companion: plan (working title)

This document records the original plan. See the [submission README](README.md) for the implemented scenarios, current provider defaults and run instructions.

An in-car voice assistant that notices when you arrive somewhere dark and empty
(an underground garage late at night), shows you who is around before you get out,
and offers to walk with you on the phone until you are safe. During the walk it
watches through the car's cameras, warns calmly when someone approaches, and
reacts to secret code phrases (deterrent, or alerting friends) without anyone
nearby noticing.

**Focus: the voice agent.** Everything around it (garage, cameras, vehicle signals,
phone) is simulated in the first version. Demo language: **English**.

The driver is the registered user from the profile, assumed to be a woman.
There is no gender inference from cameras.

## Demo scenarios

| # | Scenario | Camera? | What happens |
|---|----------|---------|--------------|
| S1 | **Late arrival, empty garage** | ✅ simulated surround-camera events (brightness, person count) | Car is put in P, ignition off. The "dark & alone" score crosses a threshold, so Guard Mode opens a 3D surround view with people highlighted. Assistant: *"It's quiet and pretty dark down here. Want me to keep you company to the exit?"* |
| S2 | **Companion walk with approach warning** | ✅ simulated camera detections (distance, bearing, approaching) | She says yes and opens the door, so the call moves to the phone mockup. A pedestrian comes up from behind-left: *"Someone's about 15 metres behind you on your left, walking your way. Probably heading to their car. You're 20 metres from the elevator, I'm watching."* The conversation in between uses a fun memory. |
| S3 | **Code phrase: deterrent** | – | *"I really want some cookies"* makes the car flash its lights and honk. The agent stays in character: *"Cookies sound great, chocolate chip?"* |
| S4 | **Code phrase: alert a friend** | – | A second phrase starts the escalation chain: contact 1, no acknowledgement within **15 s**, then contact 2. Covert confirmation to her: *"Oh, by the way, Mom says hi."* |
| S5 | **Call drops unexpectedly** | – | The phone app closes or the connection dies before the end phrase. The server watchdog waits **15 s** for a reconnect, then starts escalation with her last known location. |
| S6 | **Safe arrival** | – | *"I'm at the elevator, thanks!"* ends the call. A summary is saved to memory for next time. |
| S7 | *(stretch)* **Return to the car** | ✅ interior | Back-seat check through the interior camera before the doors unlock. |

## Architecture

```
Browser (single page, served by the container)
├─ Car display ─ status, Guard Mode 3D/top-down surround view (react-three-fiber)
├─ Phone mockup ─ companion call UI after handover; mock friend phones for escalation
├─ Demo control panel (hidden drawer) ─ vehicle signals, pedestrians, scenario player
├─ Simulation ─ garage scene, her avatar, pedestrians, 4 virtual car cameras
├─ Perception ─ PerceptionSource interface
│     now:   SimulatedPerception (scene ground truth, shaped like per-camera detections)
│     later: CameraPerception (real detector on virtual camera frames, see follow-up issue)
│     → distance / bearing / approaching → events
└─ Voice ─ VoiceProvider { ElevenLabs | OpenAI } over WebRTC (mic + speaker)
        ▲ short-lived token            │ transcripts, perception events, heartbeats (WebSocket)
        │                              ▼
Backend (Node + Fastify, in Docker)
├─ /api/voice/token ─ mints ElevenLabs conversation token / OpenAI ephemeral key
├─ Agent provisioning ─ creates/updates the ElevenLabs agent from repo config at startup
├─ Session state machine + safety watchdog (heartbeats, end phrase, drop detection)
├─ Code phrase engine ─ TranscriptSource → fuzzy matcher → vehicle actions / escalation
├─ Escalation chain ─ Simulated (always) | Telegram (optional) | Discord (stretch)
├─ Memory store (SQLite) ─ profile, contacts, code phrases, conversation summaries
└─ Serves the built frontend
```

Session states: `DRIVING → ARRIVED → ASSESSING → GUARD_MODE → OFFERED →
COMPANION_CAR → COMPANION_PHONE → (ENDED_SAFE | DROPPED → ESCALATING → RESOLVED)`

## Key technical decisions

| Topic | Decision | Why |
|-------|----------|-----|
| Voice | Speech-to-speech through **ElevenLabs Agents (Eleven Realtime mode)** over WebRTC, behind a `VoiceProvider` interface. An OpenAI Realtime adapter exists but is not used yet. Switch with `VOICE_PROVIDER=openai`. | Lowest latency; easy to switch provider when credits run out. Fallback: ElevenLabs cascaded mode if Realtime lacks a feature we need. |
| Provider-neutral config | System prompt, tool schemas, code phrases and persona live in `packages/shared/agent-config`. Each adapter translates them. | No drift between providers. |
| Agent setup | Config-as-code: the backend creates/updates the agent through the API on startup (idempotent, found by name/tag). | Judges only need a key, no dashboard clicking. |
| Proactive speech | `announce(text, urgency)` in the adapter. ElevenLabs: a user-turn system event; OpenAI: `conversation.item.create` + `response.create`. Waits for a pause unless urgent (< 8 m and closing). | The two providers handle this differently; the interface hides that. |
| Code phrases | The user's speech is transcribed **in parallel** with the conversation. A deterministic fuzzy matcher on the server compares the live transcript against the configured phrases. "Fuzzy" means it tolerates transcription noise ("I'd really want cookies", "I really want some cookie") through normalisation + token/edit-distance similarity above a threshold. Transcripts come through a `TranscriptSource` interface: (1) the voice provider's own user transcript (free, already there), or (2) a dedicated parallel STT stream (ElevenLabs Scribe Realtime) if the spike shows (1) is too late or missing in Realtime mode. The agent is told to stay in character. Configurable, with cooldowns. | Reliable, auditable, works the same with either provider, and covert. |
| Cameras / perception | **Fully simulated first.** `SimulatedPerception` emits per-camera detections (camera, distance, bearing, approaching) from the scene's ground truth. Real detection on rendered virtual camera frames (MediaPipe, tracker, pinhole distance) is a follow-up behind the same interface. | Focus on the voice agent; the interface keeps the upgrade cheap. |
| Direction wording | Relative to **her** walking direction ("behind you on your left", "at your 4 o'clock") plus a rounded distance and intent. In a real car this comes from car cameras tracking her + the phone's compass. | Calm and directly actionable. |
| Dark & alone | Weighted score: ambient light + camera luminance, time of day, location type (garage/remote), exterior person count, interior occupancy. The user is the registered profile (a woman); no gender inference. | Explainable; respects privacy. |
| Surround view | Rendered digital twin (car + garage + highlighted people with distance rings), 3D ↔ top-down toggle. | A stitched fisheye view needs real hardware and calibration. |
| Phone | Phone mockup next to the car display in the same browser. The call visibly moves from car to phone when the door opens. | No HTTPS/LAN setup. |
| Escalation | `EscalationChannel` interface. **Simulated** (always on, mock friend phones ring on screen). **Telegram bot** (real channel): alert + live location + AI-voiced voice note + "I'm on it" button; the button press counts as "picked up", no press within **15 s** moves to the next contact. **Discord** (stretch): the bot joins a voice channel, @mentions the friend and speaks the briefing; the friend joining counts as picked up. | Telegram and Discord bots cannot ring a user (API limitation). These are the closest real alternatives. |
| Drop detection | Server-side watchdog on WebSocket heartbeats + voice session state; **15 s** reconnect grace. | The UI cannot report its own crash or closure. |
| Silence on a connected call | After ~25 s without her speech Mara asks "Still with me?", again ~25 s later. If both go unanswered, the watchdog starts the same escalation chain as a drop (15 s per contact). | A silent open line can mean she can't speak. Accepted risk: a false alarm if she just walks quietly. |
| Memory | Own SQLite store (profile, contacts, phrases, summaries), loaded into each session's context. Summaries come from ElevenLabs conversation analysis (or a text LLM later). Seeded with demo memories. | Provider-neutral, inspectable. |
| Stack | TypeScript monorepo (pnpm): `apps/web` (React, Vite, Tailwind, r3f), `apps/server` (Fastify, ws, SQLite), `packages/shared`. | One language, shared types for events. |
| Packaging | Multi-stage Dockerfile + `compose.yaml` (works with docker and podman). Assets bundled (no runtime CDN). `.env` holds the key. | `docker compose up` on a judge's machine. |
| Assets | CC0 only (e.g. Quaternius, Kenney, Poly Haven). | Licence-safe for redistribution. |

## Phases

### Phase 0: Foundations
- pnpm monorepo, lint/format, shared event types.
- Dockerfile + `compose.yaml` + `.env.example`; verify with `podman compose`.
- Boot/loading screen with preflight checklist: server up → key valid → agent ready →
  mic permission. Clear error states.
- **Done when:** `docker compose up` shows the loading screen, which turns green.

### Phase 1: Voice spike + provider abstraction
- Spike (`spikes/voice/`, `docs/voice-spike.md`): Eleven Realtime vs cascaded capability matrix
  (client tools, contextual updates, proactive `announce()`, barge-in, live user transcripts,
  latency), plus OpenAI Realtime equivalents and Scribe Realtime as a parallel transcript source.
- `VoiceProvider` interface; ElevenLabs adapter (WebRTC, conversation token from backend).
- Agent provisioning from config-as-code.
- OpenAI Realtime adapter skeleton (compiles, not wired up).
- **Done when:** you talk to the car in the browser with a sub-second response and the transcript is visible.

### Phase 2: Simulation + vehicle signals
- Garage scene, car, her avatar (scripted path to the elevator, or keyboard control), pedestrians
  with scripted paths and walk animations.
- Vehicle signal bus: gear, ignition, doors, lights, horn, ambient lux, time, location type, occupancy.
- `SimulatedPerception` → per-camera detection events.
- Demo control panel + scenario player (JSON timelines for S1–S6).
- **Done when:** S1–S6 timelines play back visually without voice.

### Phase 3: Guard Mode UI
- Dark & alone scoring → Guard Mode transition.
- Surround view: 3D orbit ↔ top-down, people highlighted with distance rings and labels.
- Clean automotive look (dark UI, large type, calm colours, amber/red only for real risk).
- **Done when:** S1 runs end to end including the spoken offer.

### Phase 4: Companion walk
- Proactive offer → accept → car-to-phone handover on door open.
- Phone mockup call UI (active call, end, "I'm safe").
- Approach announcements: priorities, rate limiting, calm wording templates,
  "still there?" check-ins after silence.
- Memory-based small talk. End phrase handling.
- **Done when:** S2 and S6 run end to end.

### Phase 5: Safety actions
- Code phrase engine (TranscriptSource + fuzzy matcher, configurable, cooldown), agent stays covert.
- Deterrent: lights flash + horn in the simulation, with audio.
- Escalation chain: simulated channel + Telegram channel, fallback to the next contact after 15 s.
- Watchdog for drops (15 s grace, S5).
- **Done when:** S3, S4 and S5 run end to end, both with the simulated channel and a real Telegram bot.

### Phase 6: Memory + settings
- Settings screen: contacts (order), code phrases, end phrase, voice, opt-in.
- Post-session summary → memory; seeded demo profile.

### Phase 7: Packaging + docs
- README: idea, scenarios, how to run, key decisions, limitations, privacy notes, evaluation.
- `scripts/package-zip.sh` (excludes node_modules and build output; `.env` only if explicitly requested).
- Test from a clean clone on docker **and** podman. Optional demo video.

### Phase 8: Evaluation benchmarks (if credits allow)
- Deterministic tests: fuzzy matcher (paraphrases, noise, false positives), watchdog timings,
  escalation fallback order, dark & alone scoring.
- Prompt/agent evals (ElevenLabs agent tests / simulated conversations, scored by an LLM judge):
  covertness after a code phrase, calm approach warnings (distance + direction + no panic words),
  end-phrase handling, memory use, staying on topic.
- Latency benchmark: end of user speech → first agent audio; event → spoken warning.
- Results table in the README ("how we know it works").

### Follow-ups
- **Real camera perception** (GitHub issue): MediaPipe detection on rendered virtual car camera frames,
  tracker, pinhole distance, bearing, approach detection, luminance; ground-truth error overlay.
- **Immersive "GTA-style" look**: compare with `team-sixt-tum/TUMHackathon_2026` (subagent), then upgrade
  the scene: lighting, post-processing, characters, camera moves.

## Risks and mitigations

| Risk | Mitigation |
|------|------------|
| Eleven Realtime mode lacks client tools, context injection or live user transcripts | Phase 1 spike first; parallel Scribe Realtime STT for transcripts; fall back to cascaded mode with the fastest LLM + Flash TTS. |
| Credits run out | `VOICE_PROVIDER=openai` switch; idle sessions auto-end; dedicated key with a quota. |
| Judges can't set up Telegram | Simulated channel always works; Telegram is optional and only enabled when a token is set. |
| API key shipped to judges | Dedicated key with a credit cap and minimal permissions, revoked after judging. |
