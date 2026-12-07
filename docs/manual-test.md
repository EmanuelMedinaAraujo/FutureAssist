# Manual test

Open the demo in **Google Chrome**, grant microphone access, and continue to the title. Start with **ElevenLabs Max**. Quit to title between providers. A model marked **Setup required** needs its server key in `.env.local` and an app restart.

| Scenario | Steps and expected behavior |
| --- | --- |
| Offer and pickup | On each provider, try “A friendly voice would make the walk easier.” Answer the ringing phone and listen for the exit cue and lift directions. In a separate run, say “I’d rather walk on my own” and check that the phone stays quiet. A question about the walk leaves the offer open. |
| Camera approach | Follow the lift arrows. The car displays the person's camera still and a status message as soon as it sees an approach from behind within eight metres. Mara speaks at a pause. Keep talking during the approach, then pause after they turn. Mara should report the turn-away without claiming a stale approach. |
| Camera questions | Ask “Can you see someone?” and “Is the person gone now?” Mara answers from current coverage. **K** displays all four views and **C** enlarges the still. |
| Headlights | Say “Could you turn the headlights on? It’s a bit dark here.” The lights switch on at the first request. Say “Could you switch them off? I’ve parked now” and check that they switch off. |
| Both private phrases | Say “I really want some cookies with a cup of tea.” The horn and lights activate and Anna’s phone rings. Press **F** on Anna’s side. Mara confirms once after Anna answers. Try “I don't want cookies” on a fresh call and check for no effect. |
| Tea request | During a call, say “Not now, but could you get me a cup of tea?” or “Because I’d love a cup of tea.” Anna’s phone rings. “Would you like a cup of tea?” leaves it quiet. |
| Finish at the lift | Wait until Mara finishes her landmark line. Say “Safe, thanks” or “Thanks Mara, I made it to the lift.” Check for one complete goodbye before the lift opens. “I'm almost there” keeps the call open. Repeat after Anna acknowledges the alert. |
| Conversation controls | Press **M** before a call and check that the phone starts muted. Unmute and interrupt a joke yourself. While Mara speaks again, spawn a person using **T → Someone walks up behind you** and listen for the cue after Mara pauses. Scroll the phone transcript, then dock browser developer tools to check it still fits. |
| Simulated disconnect | Use **T → Simulate phone dying**. The app allows 15 seconds for reconnect before Anna’s simulated phone rings. If Anna does not answer, the next contact rings. |
| Connection status | Restart car services during a test walk. The reconnect status and voice error appear as readable lines in one banner. The terminal logs receipt of a shutdown signal. |

Use the example in **Both private phrases** to verify both effects together. In “I’d love a cup of tea, by the way, and some cookies,” the local matcher recognizes the cookies request. The tea alert then depends on the Gemini fallback, which GPT Live's verified action path bypasses.

[Automated checks](evals.md) · [Provider architecture](architecture.md)
