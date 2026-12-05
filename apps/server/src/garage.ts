import {
  type Detection,
  type PerceptionFrame,
  parkedSignals,
  type SceneContext,
  type SimulationInput,
  type SimulationOutput,
  type VehicleAction,
} from "@night-companion/shared";

/** One simulated vehicle per dashboard socket, just like its voice session. */
export function createGarage(send: (message: SimulationOutput) => void) {
  let signals = { ...parkedSignals };
  let frame: PerceptionFrame | undefined;
  let previousContext = "";
  let level = new Map<
    string,
    { urgency: "medium" | "high"; movedAway: boolean }
  >();
  let drove = false;
  let offered = false;
  let reached = false;
  let flashTimer: ReturnType<typeof setTimeout>;
  let hornTimer: ReturnType<typeof setTimeout>;

  const publish = () =>
    send({ type: "vehicle.signals", signals: { ...signals } });

  function updateContext() {
    if (!frame) return;
    const dark = signals.ambientLux < 25;
    const quiet =
      signals.exteriorPersonCount === 0 && signals.interiorOccupancy === 1;
    const isolated =
      signals.location !== "street" || signals.hour >= 20 || signals.hour < 6;
    const arrival =
      drove &&
      signals.gear === "P" &&
      !signals.ignition &&
      dark &&
      quiet &&
      isolated;
    const context: SceneContext = {
      session_state:
        signals.gear !== "P"
          ? "DRIVING"
          : arrival
            ? "GUARD_MODE"
            : signals.interiorOccupancy > 0
              ? "ARRIVED"
              : undefined,
      lighting: dark ? "dark" : "lit",
      person_count: signals.exteriorPersonCount,
      landmark: "elevator",
      landmark_distance_m: Math.round(frame.landmarkDistance),
    };
    const key = JSON.stringify(context);
    if (key !== previousContext) {
      previousContext = key;
      send({ type: "scene.context", context });
    }
    if (arrival && !offered) {
      offered = true;
      send({
        type: "scene.announce",
        urgency: "low",
        event: { type: "arrival_offer" },
      });
    }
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
      event: {
        type: "approach",
        direction: person.direction,
        distance_m: person.distance_m,
        behaviour: urgency === "high" ? "closing quickly" : "walking your way",
        landmark: "elevator",
        landmark_distance_m: Math.round(landmarkDistance),
      },
    });
  }

  function apply(actions: readonly VehicleAction[]) {
    for (const action of actions) {
      if (action === "headlights_on") signals.headlights = true;
      if (action === "lock") signals.locked = true;
      if (action === "flash_lights") {
        signals.flashing = true;
        clearTimeout(flashTimer);
        flashTimer = setTimeout(() => {
          signals.flashing = false;
          publish();
        }, 2400);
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
        drove = offered = reached = false;
        publish();
        break;
      case "vehicle.set":
        Object.assign(signals, message.patch);
        drove ||= signals.gear !== "P";
        publish();
        updateContext();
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
  return { apply, dispose, handle };
}
