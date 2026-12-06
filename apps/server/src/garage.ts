import {
  type Detection,
  type PerceptionFrame,
  parkedSignals,
  type SceneContext,
  type SessionState,
  type SimulationInput,
  type SimulationOutput,
  type VehicleAction,
  type VehicleSignals,
} from "@night-companion/shared";

/** Hazard flashing: about ten flashes, long enough to be noticed. */
export const FLASH_MS = 6000;
/** One horn blast and the pause after it. */
export const HORN_BEEP_MS = 420;
export const HORN_GAP_MS = 260;
/** A request honks a few times; with the flashing it sounds like an alarm. */
export const HORN_BEEPS = 3;
export const ALARM_BEEPS = 6;

/** Only people coming up behind her are news: she can see the rest. */
export const behindHer = (direction: Detection["direction"]) =>
  direction === "behind" ||
  direction === "behind_left" ||
  direction === "behind_right";

export function createGarage(
  send: (message: SimulationOutput) => void,
  companion?: {
    observe: (signals: VehicleSignals, frame?: PerceptionFrame) => void;
    state: () => SessionState;
    /** Someone near her was reported, so Mara has just spoken. */
    noticed?: () => void;
  },
) {
  let signals = { ...parkedSignals };
  let frame: PerceptionFrame | undefined;
  let previousContext = "";
  let level = new Map<
    string,
    { urgency: "medium" | "high"; movedAway: boolean }
  >();
  let reached = false;
  let flashTimer: ReturnType<typeof setTimeout>;
  let hornTimer: ReturnType<typeof setTimeout>;

  const publish = () =>
    send({ type: "vehicle.signals", signals: { ...signals } });

  function publishContext(force = false) {
    if (!frame) return;
    const context: SceneContext = {
      session_state: companion?.state(),
      lighting: signals.ambientLux < 25 ? "dark" : "lit",
      person_count: signals.exteriorPersonCount,
      landmark: "elevator",
      landmark_distance_m: Math.round(frame.landmarkDistance),
      landmark_direction: frame.landmarkDirection ?? null,
      user_seen_by: frame.userCameras ?? null,
    };
    const key = JSON.stringify(context);
    if (force || key !== previousContext) {
      previousContext = key;
      send({ type: "scene.context", context });
    }
  }

  function updateContext() {
    companion?.observe(signals, frame);
    publishContext();
    if (!frame) return;
    if (!reached && frame.landmarkDistance <= 1) {
      reached = true;
      send({
        type: "scene.announce",
        urgency: "low",
        event: { type: "landmark_reached", landmark: "elevator" },
      });
    }
  }

  function observe(person: Detection, landmarkDistance: number) {
    const previous = level.get(person.trackId);
    if (previous && !previous.movedAway && person.receding) {
      previous.movedAway = true;
      companion?.noticed?.();
      send({
        type: "scene.announce",
        urgency: "low",
        trackId: person.trackId,
        event: {
          type: "person_moved_away",
          direction: person.direction,
          behaviour: "moving away from you",
        },
      });
    }
    if (
      !person.approaching ||
      person.distance > 20 ||
      !behindHer(person.direction)
    )
      return;
    const urgency = person.distance < 8 ? "high" : "medium";
    if (
      previous &&
      (previous.urgency === "high" || previous.urgency === urgency)
    )
      return;
    level.set(person.trackId, { urgency, movedAway: false });
    companion?.noticed?.();
    send({
      type: "scene.announce",
      urgency,
      trackId: person.trackId,
      event: {
        type: "approach",
        direction: person.direction,
        distance_m: person.distance_m,
        behaviour:
          urgency === "high" ? "coming towards you" : "walking your way",
        landmark: "elevator",
        landmark_distance_m: Math.round(landmarkDistance),
      },
    });
  }

  /** Several blasts, each one a horn edge the browser plays. */
  function honk(times: number) {
    clearTimeout(hornTimer);
    let left = times;
    signals.horn = true;
    const release = () => {
      signals.horn = false;
      publish();
      left -= 1;
      if (left > 0)
        hornTimer = setTimeout(() => {
          signals.horn = true;
          publish();
          hornTimer = setTimeout(release, HORN_BEEP_MS);
        }, HORN_GAP_MS);
    };
    hornTimer = setTimeout(release, HORN_BEEP_MS);
  }

  function apply(actions: readonly VehicleAction[]) {
    for (const action of actions) {
      if (action === "headlights_on") signals.headlights = true;
      if (action === "headlights_off") signals.headlights = false;
      if (action === "lock") signals.locked = true;
      if (action === "flash_lights") {
        signals.flashing = true;
        clearTimeout(flashTimer);
        flashTimer = setTimeout(() => {
          signals.flashing = false;
          publish();
        }, FLASH_MS);
      }
      if (action === "honk")
        honk(actions.includes("flash_lights") ? ALARM_BEEPS : HORN_BEEPS);
    }
    publish();
  }

  function dispose() {
    clearTimeout(flashTimer);
    clearTimeout(hornTimer);
  }

  function handle(message: SimulationInput) {
    switch (message.type) {
      case "simulation.reset":
        dispose();
        signals = { ...parkedSignals };
        frame = undefined;
        previousContext = "";
        level = new Map();
        reached = false;
        publish();
        break;
      case "vehicle.set":
        {
          const { ambientLux, headlights } = signals;
          Object.assign(signals, message.patch);
          const lightChanged =
            ambientLux !== signals.ambientLux ||
            headlights !== signals.headlights;
          publish();
          if (lightChanged && frame?.cameraLuminance !== undefined)
            companion?.observe(signals, undefined);
          else updateContext();
        }
        break;
      case "perception.frame": {
        frame = message;
        const tracks = new Map(frame.detections.map((d) => [d.trackId, d]));
        if (tracks.size !== signals.exteriorPersonCount) {
          signals.exteriorPersonCount = tracks.size;
          publish();
        }
        updateContext();
        for (const person of tracks.values())
          observe(person, frame.landmarkDistance);
        break;
      }
      case "simulation.drop":
        send({ type: "session.drop" });
        break;
      case "simulation.deterrent":
        apply(["flash_lights", "honk"]);
        break;
    }
  }
  return { apply, dispose, handle, publish, publishContext };
}
