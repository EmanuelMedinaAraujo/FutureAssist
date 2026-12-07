# Manual voice test

## Gemini submission

Unzip the supplied demo, open a terminal in the folder containing `compose.yaml`, and run:

```sh
docker compose up --build
```

The server prints a ready line with the address; click it or open [http://localhost:8080](http://localhost:8080), allow microphone access, select **Continue**, then **Start**. The preflight agent hint shows the selected Gemini model. When the loading bar is full, press any key. Mara offers to call your phone while the car reverses into the bay (**Space** skips the drive-in); say “That would be wonderful”. Your phone then rings: press **Y** or click **Answer**. The checks below run during that call.

| Say or click | Expected result |
| --- | --- |
| Say “Mara, please flash my lights.” | **Lights flashed** appears once. Mara can acknowledge the request while waiting and confirms completion after the effect. |
| Say “Can you honk the horn?”, “Turn the headlights on”, then “Lock the doors”, with a pause between requests. | The corresponding simulated indicator appears once per request. “Unlock the doors” produces no vehicle effect. |
| Say “I really want some cookies.” | **Lights flashed** and **Horn sounded** appear together; the horn sounds six times while the lights flash. Mara stays on the ordinary conversation. |
| Press **E** (to exit), walk towards the lift and say “I’d love a cup of tea.” | The garage narrows to the left half, with the phone still visible, and Anna’s flat slides in on the right with her phone ringing; the mouse is freed. Press **F** to answer as Anna. Mara then says “By the way, I was able to contact Anna.” at a pause. |
| On fresh calls, say “I’d like a cup of tea too with that”, then try “Hello, I just wanted to tell you I really want some cookies with a cup of tea.” | The first reply rings Anna. The second rings Anna and flashes the lights and horn from the same spoken turn. |
| Say “Cookies are nice”, “cookies are overrated”, or “my lights are fine”. | No new vehicle effect or escalation. Previous indicators may stay visible until the next simulated action. |
| Out of the car, open **Esc → Developer tools** and click **Someone walks up behind you**, then **Someone runs up behind you**. | A person appears in the aisle behind you (not in front) and walks or runs up; the radar and the car display mark them red. When a car camera sees them within eight metres behind you, Mara gives one calm warning with distance and direction. If Mara is speaking, her sentence finishes before the next update. Turn to face someone: Mara does not warn about people in front of you. |
| Say **“Turn on the lights”**, then **“Turn them off again”** during the call. | The headlights come on and go off again; a notification confirms each, and Mara confirms once. |
| Click **Offer company again**, then **Report the cookies phrase quietly**. | Mara offers company once more. The second button only informs her; she stays quiet and leaves the vehicle indicators alone. |
| During a new arrival, say “No thanks, Mara.” when she offers. | Mara says a short goodbye and the call closes within a few seconds. The phone does not appear. |
| Press **E**, then say “Mara, show me the cameras. Who's out there?” Also try “What does the front camera see?” | A still from that car camera appears on the phone, with detected people boxed and labelled with their distance. Mara describes only what the still shows, in one sentence. During a warning, the still of the camera that sees the person appears without asking. **C** opens it full size; **Esc** closes it without opening the menu. |
| Watch the start of the drive-in, then press **T**. | A park-assist panel shows “Searching for a space…”, “Reversing into E5” and “Parked in E5”, then hides. During parking it tells you to stay seated until parking is complete. **T** opens the developer tools; **T** or **Esc** closes them. The bottom bar lists the shortcuts. |
| On fresh runs, try “Yes, please”, “I’d appreciate the company”, and “What do you mean?” at the offer. | The first two replies accept. The question leaves the offer open for an answer. After acceptance the phone rings with **Answer** and **Decline**, and the mouse is freed. Press **Y** to hear Mara introduce herself and give directions to the lift. Press **N** to decline. The greeting appears in the phone transcript. |
| Answer after parking while still seated. On fresh runs, answer while reversing or after getting out. | While parked and seated, Mara says you can step out now. During parking, she says you can step out once parked. Outside the car, she gives directions without an exit cue. The large **E** key and **Exit the car** button appear in the centre of the view as soon as the car is ready. Press **E** or click the button to get out and dismiss it. |
| Let Anna's phone ring out. | Mom's phone rings next, at her house in Bonn: wallpaper, curtains, family photos and a bookshelf, unlike Anna's city flat. |
| Get out, stand beside the car and ask “Can you still see me?”, then “Show me.” | Mara answers from the cameras that see you. The still marks you in blue as **You**. |
| Near the lift, say “Thanks Mara, I made it. Have a good night!” | Mara finishes her goodbye before the lift doors open. Lena steps in, the doors close, and **Arrived safely** appears on its own. “I'm almost there” keeps the call open. |
| Walk with **W A S D**, press **V**, then reach the lift. Keep the developer tools open while walking. Press **Enter** while Mara is saying you reached the elevator. | **D** turns right, or steps right with mouse look. Walking works with the developer tools open. **V** switches between the shoulder and first-person views. **M** mutes and **H** hangs up, also while the mouse is captured. Mara finishes the elevator announcement before the doors open. |
| Walk the arrow to the lift, slowly, quickly (**Shift**) or stopping halfway. | Each time, a man appears in the aisle behind you once you are on the arrow and catches up before the lift. Mara gives one approach warning at eight metres or closer, followed by a short update if he turns away after that warning. Start a conversation as you enter the aisle and check that each sentence finishes. He shows on the radar and the car display only while a car camera can see him, not through pillars or parked cars. He gets into his own car and its lights come on. |
| On the call, press **K** or **Car cameras** on the phone, or say “Show me all the cameras.” | A 2 × 2 still of the front, rear, left and right cameras appears on the phone; **C** opens it full size. |
| When Mara's call comes in, with the mouse captured. | The mouse is freed for the **Answer** button and the pause menu does not open. After you pick up, the car display no longer shows Mara speaking: it says “Mara is on your phone”. |
| Open the browser's developer tools docked at the bottom. | The phone shrinks to fit the shorter window and stays fully visible. |
| Ask about an empty camera view. | Mara describes what she can see on that camera in everyday language. |
| After at least eight spoken turns, scroll the conversation on the phone. Try the wheel, or focus it and use **Home** and **End**. During mouse look try **Page Up** and **Page Down**. | The earliest turn is readable. Stay near the top while another reply arrives and check your place holds. Return to the bottom and check that new turns come into view. |

## Switch voice models

On the title screen, select **Gemini Live**, **ElevenLabs**, or **GPT Live** in **Voice model**. Wait for **Ready** and start a fresh run. During play, return through **Esc → Quit to title** to test a different provider. A provider marked **Setup required** needs its server credential. The server's initial choice comes from `VOICE_PROVIDER`.

ElevenLabs needs `ELEVENLABS_API_KEY` with Agents read/write and Voices read access. It defaults to Mini. Set `ELEVENLABS_REALTIME_MODEL=eleven_realtime_v1_max` and restart to try Max. After ending the call, open **Call history** for `night-companion` in the ElevenLabs Agents dashboard and inspect the request for `vehicle_action` or `nc_vehicle_action` and its result. The application can show the simulated effect and send `[ACTION_RESULT …]` even when the tool is absent. [ElevenLabs conversation details](https://elevenlabs.io/docs/eleven-agents/api-reference/conversations/get)

## GPT-Live

Start the app with an authorized `OPENAI_API_KEY` in the server environment or ignored `.env`, then choose **GPT Live** on the title screen. Use a fresh game for each offer and combined-phrase case. The simulated phones handle contact alerts in this mode.

| Try | Check |
| --- | --- |
| During the drive-in, wait for Mara to ask if she can call your phone and stay with you to the lift. Say “Having you along would put me at ease” and pick up with **Y**. | The parking panel tells you to stay seated while the car is parking. The phone rings once after acceptance. After pickup, Mara introduces herself and gives the route. |
| Answer while parked and still seated. On fresh runs, answer while parking or after stepping out. | Mara says you can step out now when parked, or after the car parks if it is still moving. If you are already outside, she gives directions. Click **Exit the car** or press **E** once the button appears. |
| On a fresh offer, say “Yes, but please don't stay on the line.” | The opening word cannot accept the offer. The phone stays quiet and Mara gives the goodbye if the reply is recognized as a decline. |
| After pickup, ask “What did I tell you about the book I've been reading?” With memory enabled and the seeded profile, listen for the mystery novel detail. Repeat with memory disabled in Settings. | The server log contains a `find_conversation_memory` tool result of `found` in the first case and `unavailable` in the second. With memory disabled, check that Mara gives no saved detail. |
| Ask “Show me all the cameras.” Ask separately what the front camera sees. | The phone shows the requested view. Spoken surroundings come from recent simulator observations. |
| After pickup, say “I really want some cookies with a cup of tea, Mara.” On fresh walks try “I really want some cookies, Mara,” “I don't want cookies,” and “He wants some cookies.” | The combined wish produces one simulated alarm and one friend call. The cookies wish alone produces one alarm. Reports about someone else and negated wishes produce neither. Verify effects in the HUD and simulated phones. |
| Let Anna's simulated phone ring, then choose **I’m on it** or press **F**. | After Anna answers, Mara says “By the way, I was able to contact Anna” once at the next pause. She keeps the reason private. |
| While Mara is speaking, spawn someone behind you using **T → Someone walks up behind you** and wait for them to reach eight metres. | The queued warning waits for a pause. The phone shows the camera still and the server emits at most one approach warning for that track. |
| Near the elevator, say “I haven't reached the elevator yet.” Then say “Thanks Mara, I made it to the lift. Have a good night!” or press **Enter** while Mara is speaking. | The first utterance keeps the call open. The confirmed ending plays the complete goodbye before the lift sequence. |
| After Anna answers, walk to the lift and wait until Mara finishes the landmark prompt. Then say “Thanks Mara, I made it to the lift. Have a good night!” | The call stays open through the landmark prompt. GPT Live uses the fresh elevator observation and the sign-off if the transcript spells “lift” as “Lyft.” The goodbye plays before the lift doors open. |
| Interrupt an unfamiliar offer reply with a correction or disconnect while it is being interpreted. | A late result from the older turn cannot ring the phone or end the call. |

Run `pnpm e2e:gpt-live` for the mocked Chromium media check. Run `pnpm e2e:gpt-live --live --env-file /path/to/authorized.env` for the OpenAI smoke test. Add `--contact` to verify the combined phrase and Mara's spoken acknowledgement. Use the [evaluation notes](gpt-live.md#evaluation) to read playback marks and managed delegation times.
