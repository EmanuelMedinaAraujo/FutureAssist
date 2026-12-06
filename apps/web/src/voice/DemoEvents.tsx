import {
  type AnnounceEvent,
  formatAnnouncement,
  formatContext,
  formatCovertAction,
  type Urgency,
} from "@night-companion/shared";
import { useRef, useState } from "react";
import type { Game } from "../game/game";
import { distance, relativeDirection } from "../garage/perception";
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
  | { spawn: "behind" | "ahead"; urgency: Urgency }
);

/** Things a tester can make Mara hear, in plain words. */
const tests: Test[] = [
  {
    label: "Someone walks up behind you",
    help: "A person enters the aisle about 15 m behind you and stops 10 m away. The car cameras pick them up and Mara mentions it calmly.",
    spawn: "behind",
    urgency: "medium",
  },
  {
    label: "Someone runs at you from ahead",
    help: "A person runs towards you and stops 2–3 m away. Mara interrupts herself and warns at once.",
    spawn: "ahead",
    urgency: "high",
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
  const live = useRef(enabled);
  live.current = enabled;
  const enabledRef = () => live.current;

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
   * Spawns a real person in the garage. The car cameras normally report them
   * and the server warns Mara. If the cameras cannot see them (Lena far from
   * the car, a pillar in the way), the warning is sent directly instead.
   */
  function spawn(from: "behind" | "ahead", urgency: Urgency) {
    setError(undefined);
    const visitor = game.spawnVisitor(from);
    record(
      `${visitor.id} spawned ${from === "ahead" ? "ahead of" : "behind"} Lena`,
    );
    window.setTimeout(() => {
      const seen = game.detections.some((d) => d.trackId === visitor.id);
      if (seen) {
        record(`Car cameras see ${visitor.id}; the server warns Mara`);
        return;
      }
      if (!enabledRef()) return;
      const lena = game.world.lena;
      record(`Cameras cannot see ${visitor.id}; warning sent directly`);
      void announce(
        {
          type: "approach",
          direction: relativeDirection(lena, lena.heading, visitor),
          distance_m: Math.round(distance(lena, visitor)),
          behaviour:
            urgency === "high" ? "coming towards you" : "walking your way",
          landmark: "elevator",
          landmark_distance_m: game.elevatorDistance,
        },
        urgency,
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
        {tests.map((test) => (
          <button
            type="button"
            className="button secondary-button demo-event"
            key={test.label}
            disabled={!enabled && !("spawn" in test)}
            onClick={() =>
              "spawn" in test
                ? spawn(test.spawn, test.urgency)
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
