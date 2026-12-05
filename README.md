# Night Companion

An in-car companion for arriving in a dark, empty parking garage. Phase 0 includes the startup checks, car display, phone frame and demo controls drawer.

## Run with Compose

Run `docker compose up` or `podman compose up` from the project directory and open <http://localhost:8080>. Compose can start without credentials and shows setup hints on the boot screen.

To pass the voice check, copy `.env.example` to `.env`, set `ELEVENLABS_API_KEY` to a key with Agents access and restart with `docker compose up --force-recreate` (or its Podman equivalent). Select **Allow microphone** and then **Start**. Press **D** to toggle demo controls.

## Develop locally

Use Node.js 24 or later and pnpm. Run `pnpm install` once, then `pnpm dev` and open <http://localhost:5173>. The backend reads the workspace `.env`. The browser requests the API and WebSocket through Vite's local proxy. For a different backend port in development, run `PORT=9000 pnpm dev` so both processes use it.

Run `pnpm typecheck`, `pnpm test`, `pnpm lint`, and `pnpm build` to check the workspace. After building, `NODE_ENV=production pnpm --filter @night-companion/server start` serves the production UI at <http://localhost:8080>.
