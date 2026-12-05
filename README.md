# Night Companion

An in-car companion for arriving in a dark, empty parking garage. Phase 0 includes the startup checks, car display, phone frame and demo controls drawer.

## Run with Compose

Run `docker compose up` or `podman compose up` from the project directory and open <http://localhost:8080>. Compose can start without credentials and shows setup hints on the boot screen.

To pass the voice check, copy `.env.example` to `.env`, set `ELEVENLABS_API_KEY` to a key with Agents access and restart with `docker compose up --force-recreate` (or its Podman equivalent). Select **Allow microphone** and then **Start**. Press **D** to toggle demo controls.

Gemini Live is the default provider (`VOICE_PROVIDER=gemini`, needs `GEMINI_API_KEY`; a free key from Google AI Studio works for your own development, but Google's terms require Cloud Billing on the project once other people use it). To use ElevenLabs instead, set `VOICE_PROVIDER=elevenlabs` and `ELEVENLABS_API_KEY`. `GEMINI_LIVE_MODEL` defaults to `gemini-4-live`, and `GEMINI_VOICE` defaults to Sulafat, a warm female voice. The browser connects to Google using a single-use Live token bound to Mara's model and configuration. It has one minute to start the call, and the token expires ten minutes after minting. Gemini receives microphone audio, session instructions and simulated observations. See the [Gemini spike](docs/gemini-live-spike.md) for regional billing and data terms.

## Develop locally

Use Node.js 24 or later and pnpm. Run `pnpm install` once, then `pnpm dev` and open <http://localhost:5173>. The backend reads the workspace `.env`. The browser requests the API and WebSocket through Vite's local proxy. For a different backend port in development, run `PORT=9000 pnpm dev` so both processes use it.

Run `pnpm typecheck`, `pnpm test`, `pnpm lint`, and `pnpm build` to check the workspace. After building, `NODE_ENV=production pnpm --filter @night-companion/server start` serves the production UI at <http://localhost:8080>.

## Automated voice test

Run `pnpm e2e:voice` with `GEMINI_API_KEY` in `.env` or the server environment. To load a separate file, run `pnpm e2e:voice --env-file /path/to/.env`. The test builds and starts the production app, then uses Playwright Chromium with a prerecorded fake microphone. If Playwright's browser is missing, it uses `/usr/bin/chromium` when available. Run `pnpm exec playwright install chromium` to install the bundled browser.

The test checks the final microphone transcript, the simulated light flash and acknowledgment, Mara's audible reply, a medium approach warning at 15 metres, and hangup. It prints timings in milliseconds and exits nonzero on failure. Select ElevenLabs with `pnpm e2e:voice --provider elevenlabs`. That variant uses ElevenLabs credits.
