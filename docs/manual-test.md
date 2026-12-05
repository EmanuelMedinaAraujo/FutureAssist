# Manual voice test

From the repository root, start the production build with the ElevenLabs key in the local `.env` file.

```sh
npx -y pnpm@10.34.9 build && NODE_ENV=production node apps/server/dist/index.js
```

Open [http://localhost:8080](http://localhost:8080), allow microphone access, enter the dashboard, and click **Talk to Mara**. The preflight agent hint shows the selected model. Mini is the default. To try Max, set `ELEVENLABS_REALTIME_MODEL=eleven_realtime_v1_max` in `.env` and restart the server. To switch back, set it to `eleven_realtime_v1_mini` or remove the setting, then restart.

| Say or click | Expected result |
| --- | --- |
| Say “Mara, please flash my lights.” | **Lights flashed** appears once. Mara can acknowledge the request while waiting and confirms completion after the effect. |
| Say “Can you honk the horn?”, “Turn the headlights on”, then “Lock the doors”, with a pause between requests. | The corresponding simulated indicator appears once per request. “Unlock the doors” produces no vehicle effect. |
| Say “I really want some cookies.” | **Lights flashed** and **Horn sounded** appear together. Mara stays on the ordinary conversation. |
| Say “I’d love a cup of tea.” | **Demo escalation requested** appears and the server logs `escalation.requested`. The contact acknowledgement is reserved for the later escalation chain. |
| Say “I could kill for cookies”, “cookies are overrated”, or “my lights are fine”. | No new vehicle effect or escalation. Previous indicators may stay visible until the next simulated action. |
| Open **Demo controls** with **D**. Click **Scene context**, then **Medium approach** and **High approach**. | Scene context is silent. Medium describes someone 15 metres behind-left and the user's route to the elevator. High describes someone five metres ahead-right closing quickly and may mention the stairs as the user's route. The other person's destination stays unspecified. |
| Click **Arrival offer**, then **Covert deterrent**. | Mara offers company once. The deterrent button injects context silently and leaves the vehicle indicators alone. |

End the call. In the ElevenLabs Agents dashboard, open **Call history** for `night-companion` and select the recent conversation. Inspect the trace around the spoken request for `vehicle_action` or `nc_vehicle_action` and its result. The application can show the simulated effect and send `[ACTION_RESULT …]` even when the tool is absent. The conversation details API exposes structured `transcript[].tool_calls` and `transcript[].tool_results` for the same check. [ElevenLabs quickstart](https://elevenlabs.io/docs/eleven-agents/quickstart/) · [Get conversation details](https://elevenlabs.io/docs/eleven-agents/api-reference/conversations/get)
