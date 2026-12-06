# Manual voice test

From the project root, copy `.env.example` to `.env` and set `GEMINI_API_KEY` for the default Gemini Live provider. With Node.js 24+ installed, run:

```sh
npx -y pnpm@10.34.9 install --frozen-lockfile
npx -y pnpm@10.34.9 build
NODE_ENV=production node apps/server/dist/index.js
```

The server prints a ready line with the address; click it or open [http://localhost:8080](http://localhost:8080), allow microphone access, select **Continue**, then **Start**. The preflight agent hint shows the selected Gemini model. When the loading bar is full, press any key. Mara offers to call your phone while the car reverses into the bay (**Space** skips the drive-in); say “Yes, please”. Your phone then rings: press **Y** or click **Answer**. The checks below run during that call.

| Say or click | Expected result |
| --- | --- |
| Say “Mara, please flash my lights.” | **Lights flashed** appears once. Mara can acknowledge the request while waiting and confirms completion after the effect. |
| Say “Can you honk the horn?”, “Turn the headlights on”, then “Lock the doors”, with a pause between requests. | The corresponding simulated indicator appears once per request. “Unlock the doors” produces no vehicle effect. |
| Say “I really want some cookies.” | **Lights flashed** and **Horn sounded** appear together; the horn sounds six times while the lights flash. Mara stays on the ordinary conversation. |
| Press **E**, walk towards the lift and say “I’d love a cup of tea.” | The garage narrows to the left half, with the phone still visible, and Anna’s flat slides in on the right with her phone ringing; the mouse is freed. Press **F** to answer as Anna. Mara then says “By the way, I was able to contact Anna.” at a pause. |
| Say “I could kill for cookies”, “cookies are overrated”, or “my lights are fine”. | No new vehicle effect or escalation. Previous indicators may stay visible until the next simulated action. |
| Out of the car, open **Esc → Developer tools** and click **Someone walks up behind you**, then **Someone runs up behind you**. | A person appears in the aisle behind you (not in front) and walks or runs up; the radar and the car display mark them red. Once a car camera sees them, Mara calmly mentions the person behind, with distance and direction. For the runner she interrupts herself and warns at once. Turn to face someone: Mara does not warn about people in front of you. |
| Say **“Turn on the lights”**, then **“Turn them off again”** during the call. | The headlights come on and go off again; a notification confirms each, and Mara confirms once. |
| Click **Offer company again**, then **Report the cookies phrase quietly**. | Mara offers company once more. The second button only informs her; she stays quiet and leaves the vehicle indicators alone. |
| During a new arrival, say “No thanks, Mara.” when she offers. | Mara says a short goodbye and the call closes within a few seconds. The phone does not appear. |
| Press **E**, then say “Mara, show me the cameras. Who's out there?” Also try “What does the front camera see?” | A still from that car camera appears on the phone, with detected people boxed and labelled with their distance. Mara describes only what the still shows, in one sentence. During a warning, the still of the camera that sees the person appears without asking. **C** opens it full size; **Esc** closes it without opening the menu. |
| Watch the start of the drive-in, then press **T**. | A park-assist panel shows “Searching for a space…”, “Reversing into E5” and “Parked in E5”, then hides. **T** opens the developer tools; **T** or **Esc** closes them. The bottom bar lists the shortcuts. |
| Accept the offer. | Mara says “Calling your phone now.” The phone rings with **Answer** and **Decline**, and the mouse is freed. **Y** answers: Mara greets you and gives the way to the lift relative to where you are (to the right of the driver's seat). **N** instead ends the call. Her words appear on the phone, not across the screen. |
| Let Anna's phone ring out. | Mom's phone rings next, at her house in Bonn: wallpaper, curtains, family photos and a bookshelf, unlike Anna's city flat. |
| Get out, stand beside the car and ask “Can you still see me?”, then “Show me.” | Mara answers from the cameras that see you. The still marks you in blue as **You**. |
| Near the lift, say “Thanks Mara, I made it. Have a good night!” | Mara says good night and the call ends on its own (**Arrived safely**), without pressing **H**. “I'm almost there” keeps the call open. |
| Walk with **W A S D**, press **V**, then reach the lift. Keep the developer tools open while walking. | **D** turns right, or steps right with mouse look. Walking works with the developer tools open. **V** switches between the shoulder and first-person views. **M** mutes and **H** hangs up, also while the mouse is captured. At the lift, saying “I'm at the lift, thanks” or pressing **Enter** opens the lift doors; she steps in, the doors close and **Arrived safely** appears. |
| Walk the arrow to the lift, slowly, quickly (**Shift**) or stopping halfway. | Each time, a man appears in the aisle behind you once you are on the arrow and catches up before the lift. Mara gives his distance and says he is behind you; when he turns off to his car, she corrects herself. He shows on the radar and the car display only while a car camera can see him, not through pillars or parked cars. He gets into his own car and its lights come on. |
| On the call, press **K** or **Car cameras** on the phone, or say “Show me all the cameras.” | A 2 × 2 still of the front, rear, left and right cameras appears on the phone; **C** opens it full size. |
| When Mara's call comes in, with the mouse captured. | The mouse is freed for the **Answer** button and the pause menu does not open. After you pick up, the car display no longer shows Mara speaking: it says “Mara is on your phone”. |
| Open the browser's developer tools docked at the bottom. | The phone shrinks to fit the shorter window and stays fully visible. |

To test ElevenLabs, set `VOICE_PROVIDER=elevenlabs` and `ELEVENLABS_API_KEY` in `.env` and restart. ElevenLabs defaults to Mini. Set `ELEVENLABS_REALTIME_MODEL=eleven_realtime_v1_max` and restart to try Max. After ending the call, open **Call history** for `night-companion` in the ElevenLabs Agents dashboard and inspect the request for `vehicle_action` or `nc_vehicle_action` and its result. The application can show the simulated effect and send `[ACTION_RESULT …]` even when the tool is absent. [ElevenLabs conversation details](https://elevenlabs.io/docs/eleven-agents/api-reference/conversations/get)
