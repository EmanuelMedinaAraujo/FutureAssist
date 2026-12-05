# Manual voice test

From the project root, copy `.env.example` to `.env` and set `GEMINI_API_KEY` for the default Gemini Live provider. With Node.js 24+ installed, run:

```sh
npx -y pnpm@10.34.9 install --frozen-lockfile
npx -y pnpm@10.34.9 build
NODE_ENV=production node apps/server/dist/index.js
```

Open [http://localhost:8080](http://localhost:8080), allow microphone access and select **Start**. The preflight agent hint shows the selected Gemini model. Wait for the car to park, or press **Space**, and say “Yes, please” when Mara offers company. The call starts on the phone, and the checks below run during that call.

| Say or click | Expected result |
| --- | --- |
| Say “Mara, please flash my lights.” | **Lights flashed** appears once. Mara can acknowledge the request while waiting and confirms completion after the effect. |
| Say “Can you honk the horn?”, “Turn the headlights on”, then “Lock the doors”, with a pause between requests. | The corresponding simulated indicator appears once per request. “Unlock the doors” produces no vehicle effect. |
| Say “I really want some cookies.” | **Lights flashed** and **Horn sounded** appear together. Mara stays on the ordinary conversation. |
| Press **E**, walk towards the lift and say “I’d love a cup of tea.” | The contact chain starts. Open **Esc → Friends’ phones** to see the alert and acknowledge it. |
| Say “I could kill for cookies”, “cookies are overrated”, or “my lights are fine”. | No new vehicle effect or escalation. Previous indicators may stay visible until the next simulated action. |
| Open **Esc → Developer tools**. Click **Scene context**, then **Medium approach** and **High approach**. | Scene context is silent. Medium describes someone 15 metres behind-left and the user's route to the elevator. High describes someone five metres ahead-right closing quickly and may mention the stairs as the user's route. The other person's destination stays unspecified. |
| Click **Arrival offer**, then **Covert deterrent**. | Mara offers company again once. The deterrent button injects context silently and leaves the vehicle indicators alone. |
| Walk with **W A S D**, press **V**, then reach the lift. | **D** turns right, or steps right with mouse look. **V** switches between the shoulder and first-person views. At the lift, saying “I'm at the lift, thanks” or pressing **Enter** shows **Arrived safely**. |

To test ElevenLabs, set `VOICE_PROVIDER=elevenlabs` and `ELEVENLABS_API_KEY` in `.env` and restart. ElevenLabs defaults to Mini. Set `ELEVENLABS_REALTIME_MODEL=eleven_realtime_v1_max` and restart to try Max. After ending the call, open **Call history** for `night-companion` in the ElevenLabs Agents dashboard and inspect the request for `vehicle_action` or `nc_vehicle_action` and its result. The application can show the simulated effect and send `[ACTION_RESULT …]` even when the tool is absent. [ElevenLabs conversation details](https://elevenlabs.io/docs/eleven-agents/api-reference/conversations/get)
