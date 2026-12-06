import {
  type AnnounceEvent,
  formatAnnouncement,
  formatContext,
  formatCovertAction,
  type Urgency,
} from "@night-companion/shared";
import { useState } from "react";
import type { Game } from "../game/game";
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
} & (
  | { urgency: Urgency; event: AnnounceEvent }
  | { context: string }
  | { spawn: "walk" | "run" }
);

/** Things a tester can make Mara hear, in plain words. */
const tests: Test[] = [
  {
    label: "Someone walks up behind you",
    help: "A person enters the aisle about 16 m behind you and stops about 6 m away. Mara mentions them once a camera sees them within 8 m.",
    spawn: "walk",
  },
  {
    label: "Someone runs up behind you",
    help: "A person runs up behind you and stops 2–3 m away. Once the car cameras see them, Mara gives their latest distance at the next pause.",
    spawn: "run",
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

export function DemoEvents({
  voice,
  game,
}: {
  voice: VoiceControls;
  game: Game;
}) {
  const [log, setLog] = useState<{ text: string; id: string }[]>([]);
  const [error, setError] = useState<string>();
  const enabled = voice.state === "listening" || voice.state === "speaking";
  const available = voice.canInjectDemoEvents
    ? tests
    : tests.filter((test) => "spawn" in test);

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

  /**
   * Spawns a real person in the garage behind Lena. Only the car cameras
   * report them: out of their sight, or in front of her, Mara stays quiet.
   */
  function spawn(pace: "walk" | "run") {
    setError(undefined);
    const visitor = game.spawnVisitor(pace);
    record(`${visitor.id} spawned behind Lena`);
    window.setTimeout(() => {
      record(
        game.detections.some((d) => d.trackId === visitor.id)
          ? `Car cameras see ${visitor.id}`
          : `Car cameras cannot see ${visitor.id} yet`,
      );
    }, 2200);
  }

  return (
    <>
      <h3 className="demo-events-title">Test Mara</h3>
      {!enabled && (
        <p className="demo-events-hint">
          People can walk in any time. Accept Mara’s call to hear her react.
        </p>
      )}
      <div className="demo-events">
        {available.map((test) => (
          <button
            type="button"
            className="button secondary-button demo-event"
            key={test.label}
            disabled={!enabled && !("spawn" in test)}
            onClick={() =>
              "spawn" in test
                ? spawn(test.spawn)
                : "context" in test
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
