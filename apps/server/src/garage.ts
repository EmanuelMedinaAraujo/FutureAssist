import {
  type AnnounceEvent,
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
  let observedAt = -Infinity;
  let previousContext = "";
  const announcedTracks = new Map<string, "warned" | "away">();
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
    const previous = announcedTracks.get(person.trackId);
    if (previous) {
      if (person.receding && previous === "warned") {
        announcedTracks.set(person.trackId, "away");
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
      return;
    }
    if (
      !person.approaching ||
      person.distance > 8 ||
      !behindHer(person.direction)
    )
      return;
    announcedTracks.set(person.trackId, "warned");
    companion?.noticed?.();
    send({
      type: "scene.announce",
      urgency: "high",
      trackId: person.trackId,
      event: {
        type: "approach",
        direction: person.direction,
        distance_m: person.distance_m,
        behaviour: "coming towards you",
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
        announcedTracks.clear();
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
        observedAt = Date.now();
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
  const recent = () => (Date.now() - observedAt < 3000 ? frame : undefined);
  return {
    apply,
    dispose,
    handle,
    publish,
    publishContext,
    nearElevator: () => (recent()?.landmarkDistance ?? Infinity) <= 3,
    cameraObservation() {
      const current = recent();
      if (!current) return { status: "unavailable" } as const;
      return {
        status: "observed",
        simulated: true,
        landmark: "elevator",
        landmark_distance_m: Math.round(current.landmarkDistance),
        landmark_direction: current.landmarkDirection ?? null,
        user_seen_by: current.userCameras ?? [],
        people: current.detections
          .slice(0, 8)
          .map(({ camera, distance_m, direction, approaching }) => ({
            camera,
            distance_m,
            direction,
            approaching,
          })),
      } as const;
    },
    currentAnnouncement(event: AnnounceEvent, trackId?: string) {
      if (event.type !== "approach" || !trackId) return event;
      const track = recent()?.detections.find((d) => d.trackId === trackId);
      if (
        track?.approaching &&
        track.distance <= 8 &&
        behindHer(track.direction)
      )
        return {
          ...event,
          direction: track.direction,
          distance_m: track.distance,
        };
    },
  };
}
