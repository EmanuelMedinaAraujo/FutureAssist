import {
  type AnnounceEvent,
  formatAnnouncement,
  formatContext,
  formatCovertAction,
  type Urgency,
} from "@night-companion/shared";
import { useState } from "react";
import type { VoiceControls } from "./useVoice";

const parked = formatContext({
  session_state: "GUARD_MODE",
  lighting: "dark",
  person_count: 0,
});
const demoContext = formatContext({
  session_state: "COMPANION_PHONE",
  lighting: "dark",
  person_count: 1,
  landmark: "elevator",
  landmark_distance_m: 20,
});
const deterrent = formatCovertAction({ type: "deterrent_triggered" });

type Test = {
  label: string;
  help: string;
} & ({ urgency: Urgency; event: AnnounceEvent } | { context: string });

/** Things a tester can make Mara hear, in plain words. */
const tests: Test[] = [
  {
    label: "Someone 15 m behind you",
    help: "Medium warning: Mara mentions it calmly once she can.",
    urgency: "medium",
    event: {
      type: "approach",
      direction: "behind_left",
      distance_m: 15,
      behaviour: "walking your way",
      landmark: "elevator",
      landmark_distance_m: 20,
    },
  },
  {
    label: "Someone 5 m ahead, closing fast",
    help: "High warning: Mara interrupts herself and warns at once.",
    urgency: "high",
    event: {
      type: "approach",
      direction: "ahead_right",
      distance_m: 5,
      behaviour: "closing quickly",
      landmark: "elevator",
      landmark_distance_m: 20,
    },
  },
  {
    label: "Offer company again",
    help: "Mara asks once more whether you’d like her on the line.",
    urgency: "low",
    event: { type: "arrival_offer" },
  },
  {
    label: "Update the scene quietly",
    help: "Tells Mara it is dark, one person is around and the lift is 20 m away. She should stay quiet.",
    context: demoContext,
  },
  {
    label: "Report the cookies phrase quietly",
    help: "Tells Mara the lights flashed because of the secret phrase. She must not mention it.",
    context: deterrent,
  },
];

export function DemoEvents({ voice }: { voice: VoiceControls }) {
  const [log, setLog] = useState<{ text: string; id: string }[]>([]);
  const [error, setError] = useState<string>();
  const enabled = voice.state === "listening" || voice.state === "speaking";

  function record(text: string) {
    const id = crypto.randomUUID();
    setLog((previous) => [...previous.slice(-4), { text, id }]);
  }

  function sendContext(text: string) {
    setError(undefined);
    try {
      voice.injectContext(text);
      record(text);
    } catch {
      setError("Could not send this event.");
    }
  }

  async function announce(event: AnnounceEvent, urgency: Urgency) {
    setError(undefined);
    try {
      if (event.type === "arrival_offer") {
        voice.injectContext(parked);
        record(parked);
      }
      await voice.announce(event, urgency);
      record(formatAnnouncement(event, urgency));
    } catch {
      setError("The announcement could not be sent.");
    }
  }

  return (
    <>
      <h3 className="demo-events-title">Test Mara</h3>
      {!enabled && (
        <p className="demo-events-hint">Accept Mara’s call first.</p>
      )}
      <div className="demo-events">
        {tests.map((test) => (
          <button
            type="button"
            className="button secondary-button demo-event"
            key={test.label}
            disabled={!enabled}
            onClick={() =>
              "context" in test
                ? sendContext(test.context)
                : void announce(test.event, test.urgency)
            }
          >
            <span>{test.label}</span>
            <small>{test.help}</small>
          </button>
        ))}
      </div>
      {error && (
        <p className="voice-error" role="alert">
          {error}
        </p>
      )}
      {log.length > 0 && (
        <ol
          className="demo-event-log"
          aria-label="Sent to Mara"
          aria-live="polite"
        >
          {log.map(({ text, id }) => (
            <li key={id}>
              <code>{text}</code>
            </li>
          ))}
        </ol>
      )}
    </>
  );
}
