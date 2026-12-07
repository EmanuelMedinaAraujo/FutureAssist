# Night Companion

Mara is a voice companion for women walking alone from a parked car in the dark. In this playable garage demo, the car offers to call your phone, shows what its cameras can see, and can quietly alert a trusted contact. The garage, cameras, vehicle controls and contacts are simulated. The conversation is live.

The reviewer ZIP includes `demo.mp4`, a 1:50 walkthrough of the phone call, camera warning, contact fallback, and lift arrival.

## Run it

**Google Chrome is recommended.** Chromium also works. Use a microphone and an internet connection. Extract the ZIP and open a terminal in the folder containing `compose.yaml`.

Use Docker Compose 2.24 or newer, or Podman with a compatible Compose provider.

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

The server prints its browser address. The private reviewer ZIP includes its voice configuration. For a different Docker port, run `APP_PORT=8090 docker compose up --build` and open [localhost:8090](http://localhost:8090/). [Voice setup and deployment](docs/production.md)

## Try the walk

**Scenario 1 — Park alone after dark.** The car offers a phone companion and helps Lena notice an approach behind her while she keeps walking.

1. **Park.** Stay seated until the car finishes reversing into bay E5. When Mara offers to call, say “A friendly voice would make the walk easier” or answer in your own words. Then answer the ringing phone.
2. **Walk.** Press **E** to exit and use **WASD** to follow the arrows. The cameras show a detected approach from behind within eight metres. Mara speaks at a pause. Press **K** to see all four views.
3. **Arrive.** At the lift, tell Mara you made it or press **Enter**. The lift opens after her goodbye finishes.

**Scenario 2 — Ask a friend for help discreetly.** While on the call, say “I really want some cookies” to flash the lights and sound the horn, or “I’d love a cup of tea” to ring Anna. A single utterance can do both. Press **F** to answer as Anna. Use **T → Simulate phone dying** on another walk to see the contact fallback after the reconnect window.

![Flow from parking through phone pickup, camera warnings and arrival](docs/walk-flow.svg)

## Architecture

![Browser, simulator policy and three interchangeable voice services](docs/overview.svg)

The browser renders the garage and four camera views. The simulator derives detections from camera coverage and occlusion. The server checks final speech and these observations before triggering a simulated action. The voice adapters wait for a pause to deliver cues. The browser plays the full goodbye before the lift sequence.

- [Architecture by provider](docs/architecture.md)
- [Manual test scenarios](docs/manual-test.md)
- [Evaluation results and commands](docs/evals.md)
- [Deployment and credential settings](docs/production.md)
- [Asset credits](apps/web/public/models/CREDITS.md)
