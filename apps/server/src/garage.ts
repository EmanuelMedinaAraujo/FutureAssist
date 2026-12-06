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

export function createGarage(
  send: (message: SimulationOutput) => void,
  companion?: {
    observe: (signals: VehicleSignals, frame?: PerceptionFrame) => void;
    state: () => SessionState;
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
    if (!person.approaching || person.distance > 20) return;
    const urgency = person.distance < 8 ? "high" : "medium";
    if (
      previous &&
      (previous.urgency === "high" || previous.urgency === urgency)
    )
      return;
    level.set(person.trackId, { urgency, movedAway: false });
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
      if (action === "honk") {
        signals.horn = true;
        clearTimeout(hornTimer);
        hornTimer = setTimeout(() => {
          signals.horn = false;
          publish();
        }, 670);
      }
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
