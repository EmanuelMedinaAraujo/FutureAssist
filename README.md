# Night Companion

Mara is a voice companion for women walking alone from a parked car in the dark. In this playable garage demo, the car offers to call your phone, shows what its cameras can see, and can quietly alert a trusted contact. The garage, cameras, vehicle controls and contacts are simulated. The conversation is live.

## Run it

**Google Chrome is recommended.** Chromium also works. Use a microphone and an internet connection.

```sh
docker compose up --build
# Podman alternative
podman compose up --build
```

Open [localhost:8080](http://localhost:8080/). Select **Allow microphone**, **Continue**, then **Start**. Press any key when the garage finishes loading. **Voice model** on the title screen lets you switch providers between playthroughs. ElevenLabs Max is the default.

### Build without Docker

Install Node.js 24 or newer and npm. From the project folder run:

```sh
npx -y pnpm@10.34.9 install --frozen-lockfile
npx -y pnpm@10.34.9 build
NODE_ENV=production node apps/server/dist/index.js
```

The server prints its browser address. The private reviewer ZIP includes its voice configuration. A checkout can use a server-side `.env.local` based on [the environment template](.env.example). If a model says **Setup required**, add its key there and restart the manual server or run `docker compose up -d --force-recreate`. For Docker on a different port, run `APP_PORT=8090 docker compose up --build`.

## Try the walk

**Scenario 1 — Park alone after dark.** The car offers a phone companion and helps Lena notice an approach behind her while she keeps walking.

1. **Park.** Stay seated while the car reverses into bay E5. Accept Mara’s offer in your own words, then answer the ringing phone.
2. **Walk.** Press **E** to exit and use **WASD** to follow the arrows. The cameras show a detected approach from behind within eight metres. Mara speaks at a pause. Press **K** to see all four views.
3. **Arrive.** At the lift, tell Mara you made it or press **Enter**. The lift opens after her goodbye finishes.

**Scenario 2 — Ask a friend for help discreetly.** While on the call, say “I really want some cookies” to flash the lights and sound the horn, or “I’d love a cup of tea” to ring Anna. A single utterance can do both. Press **F** to answer as Anna. Use **T → Simulate phone dying** on another walk to see the contact fallback after the reconnect window.

![Flow from parking through phone pickup, camera warnings and arrival](docs/walk-flow.svg)

## Architecture

![Browser, simulator policy and three interchangeable voice services](docs/overview.svg)

The browser runs the simulation, renders the camera views and carries the microphone and speaker audio. The server verifies final speech and camera observations before changing the walk or triggering a simulated action. It queues camera updates and authorizes one browser-controlled goodbye.

- [Architecture by provider](docs/architecture.md)
- [Manual test scenarios](docs/manual-test.md)
- [Evaluation results and commands](docs/evals.md)
- [Deployment and credential settings](docs/production.md)
- [Asset credits](apps/web/public/models/CREDITS.md)
