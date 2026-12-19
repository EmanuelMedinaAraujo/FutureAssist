# Night Companion

**Mara** is an in-car voice companion for walking alone from a parked car at night. The car notices that the garage is dark and empty and offers to call your phone. While you walk to the lift, it watches through its cameras and tells you calmly when someone comes up behind you. Code phrases flash the lights or alert a friend without anyone nearby noticing.

This is a playable 3D prototype. The garage, cameras, vehicle and contacts are simulated. The conversation is live, with ElevenLabs, OpenAI GPT Live or Gemini Live as the voice model.

[![Night Companion demo: park, phone call, camera warning, alerting a friend, arrival at the lift](docs/media/demo.webp)](docs/media/demo.mp4)

<sub>Sped-up preview with no sound. Click it for the full 1:50 recording.</sub>

| | |
|---|---|
| ![Mara offers to call while the car parks](docs/screenshots/companion-guard.png) | ![Incoming call from Mara](docs/screenshots/companion-incoming.png) |
| **Arrival.** The car checks the garage and Mara offers to stay on the line. | **Hand-over.** The call moves from the car to your phone. |
| ![Walking to the lift with the call on the phone](docs/screenshots/companion-phone.png) | ![All four car cameras with a person marked](docs/screenshots/camera-enlarged.png) |
| **The walk.** Camera stills and the live transcript stay on the phone. | **Cameras.** Detections come from camera coverage and occlusion. |
| ![A friend receives a discreet alert](docs/screenshots/friend-call.png) | ![Settings with contacts, phrases and memories](docs/screenshots/settings.png) |
| **Code phrase.** "I'd love a cup of tea" quietly alerts a trusted contact. | **Settings.** Contacts, code phrases and memories Mara can use. |

## Run it

You need a microphone, Chrome or Chromium, and an API key for at least one voice provider.

```sh
cp .env.example .env    # add ELEVENLABS_API_KEY, OPENAI_API_KEY and/or GEMINI_API_KEY
docker compose up --build
```

Open [localhost:8080](http://localhost:8080/). Podman works as well (`podman compose up --build`).

Without Docker, use Node.js 24 or newer:

```sh
npx -y pnpm@10.34.9 install --frozen-lockfile
npx -y pnpm@10.34.9 build
NODE_ENV=production node apps/server/dist/index.js
```

`pnpm dev` runs Vite and the server with hot reload. See [docs/production.md](docs/production.md) for every setting, and [docs/telegram-setup.md](docs/telegram-setup.md) to send real alerts to contacts.

## Try it

1. **Park.** Stay in the car while it reverses into the bay. When Mara offers to call, say yes, then answer the phone.
2. **Walk.** Press **E** to get out and use **WASD** to follow the arrows. Someone approaches from behind, and Mara mentions it at the next pause. Press **K** to see all four cameras.
3. **Use a code phrase.** Say "I really want some cookies" to flash the lights and sound the horn, or "I'd love a cup of tea" to alert Anna. Press **F** to answer as Anna.
4. **Arrive.** Tell Mara you made it. The lift opens after she says goodbye.

Press **T** to open the simulation controls. **Simulate phone dying** shows what happens when the call drops: the server waits for a reconnect, then alerts your contacts.

## How it works

![Browser, simulator and three interchangeable voice providers](docs/overview.svg)

- **Web** (`apps/web`): React Three Fiber garage, four simulated car cameras, the phone UI and one adapter per voice provider.
- **Server** (`apps/server`): Fastify. It mints short-lived voice tokens so provider keys never reach the browser. It also matches code phrases against the final transcript and the camera observations, runs the escalation chain for contacts and a dropped call, and stores memories in SQLite.
- **Shared** (`packages/shared`): the agent prompt, tool schemas and simulation rules.

Testing: `pnpm test` runs the unit tests. The browser end-to-end tests play synthesized speech into a fake microphone, and the evals compare the three providers on latency and behaviour. Both call the live APIs.

More: [architecture](docs/architecture.md) · [provider comparison](docs/voice-comparison.md) · [evals](docs/evals.md) · [manual test plan](docs/manual-test.md) · [agent prompt](docs/agent-prompt.md)

## Status and credits

This was a prototype and is no longer developed. Character models come from [Microsoft Rocketbox](https://github.com/microsoft/Microsoft-Rocketbox) (MIT).

The detailed car in the screenshots and recording is a third-party model that is **not included**. A fresh clone shows a simple built-in car instead. [CREDITS.md](apps/web/public/models/CREDITS.md) says where to get the original and how to install it.
