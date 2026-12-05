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

const announcements = [
  {
    label: "Medium approach",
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
    label: "High approach",
    urgency: "high",
    event: {
      type: "approach",
      direction: "ahead_right",
      distance_m: 5,
      behaviour: "closing quickly",
      landmark: "stairs on your left",
    },
  },
  { label: "Arrival offer", urgency: "low", event: { type: "arrival_offer" } },
] satisfies { label: string; urgency: Urgency; event: AnnounceEvent }[];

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
      <div className="demo-events">
        <button
          type="button"
          className="button secondary-button"
          disabled={!enabled}
          onClick={() => sendContext(demoContext)}
        >
          Scene context
        </button>
        {announcements.map(({ label, urgency, event }) => (
          <button
            type="button"
            className="button secondary-button"
            key={label}
            disabled={!enabled}
            onClick={() => void announce(event, urgency)}
          >
            {label}
          </button>
        ))}
        <button
          type="button"
          className="button secondary-button"
          disabled={!enabled}
          onClick={() => sendContext(deterrent)}
        >
          Covert deterrent
        </button>
      </div>
      {error && (
        <p className="voice-error" role="alert">
          {error}
        </p>
      )}
      {log.length > 0 && (
        <ol
          className="demo-event-log"
          aria-label="Outgoing events"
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
