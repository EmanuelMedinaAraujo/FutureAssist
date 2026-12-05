import {
  type Detection,
  type Direction,
  directions,
  isCompanionActive,
  parkedSignals,
  type SessionState,
  type SimulationInput,
  type SimulationOutput,
  type VehicleSignals,
} from "@night-companion/shared";
import {
  carBay,
  distance,
  elevator,
  type PerceptionSource,
  SimulatedPerception,
  type Walker,
  type World,
} from "./perception";
import s1 from "./scenarios/s1.json";
import s2 from "./scenarios/s2.json";
import s3 from "./scenarios/s3.json";
import s5 from "./scenarios/s5.json";
import s6 from "./scenarios/s6.json";
import { parseScenario, pose } from "./timeline";

const start = parseScenario(s1);
export const scenarios = [start, ...[s2, s3, s5, s6].map(parseScenario)];
type Send = (message: SimulationInput) => boolean;
const clamp = (n: number, min: number, max: number) =>
  Math.max(min, Math.min(max, n));

export class GaragePlayer {
  scenario = start;
  mode: "scenario" | "free" = "scenario";
  playing = false;
  sessionState: SessionState = "DRIVING";
  speed = 1;
  time = 0;
  signals: VehicleSignals = { ...parkedSignals };
  world: World = {
    car: { ...carBay },
    lena: { x: 1.8, z: 5, heading: 0, moving: false, id: "Lena" },
    people: [],
  };
  detections: Detection[] = [];
  latestEvent = "";
  keys = new Set<string>();
  private source: PerceptionSource = new SimulatedPerception();
  private spawned: (Walker & { speed: number })[] = [];
  private serial = 0;
  private clock = 0;
  private nextSample = 0;
  private cueIndex = 0;
  private lastFrame = "";

  constructor(private send: Send) {}

  reset(id = this.scenario.id, mode: "free" | "scenario" = this.mode) {
    this.scenario = scenarios.find((s) => s.id === id) ?? this.scenario;
    this.mode = mode;
    this.sessionState = "DRIVING";
    this.clock = this.nextSample = this.time = this.cueIndex = this.serial = 0;
    this.playing = mode === "free";
    this.keys.clear();
    this.spawned = [];
    this.source = new SimulatedPerception();
    this.latestEvent = this.lastFrame = "";
    this.send({ type: "simulation.reset" });
    this.world = {
      car: { ...carBay },
      lena: { x: 1.8, z: 5, heading: 0, moving: false, id: "Lena" },
      people: [],
    };
    if (mode === "scenario") {
      this.place();
      this.cues();
    } else this.send({ type: "vehicle.set", patch: { interiorOccupancy: 0 } });
    this.sample();
  }

  enterFreeWalk() {
    if (!isCompanionActive(this.sessionState)) {
      this.reset(this.scenario.id, "free");
      return;
    }
    this.mode = "free";
    this.playing = true;
    this.spawned = this.world.people.map((person) => ({ ...person, speed: 0 }));
    if (this.sessionState === "COMPANION_CAR") {
      this.send({
        type: "vehicle.set",
        patch: { driverDoor: "open", interiorOccupancy: 0 },
      });
    }
  }

  get waitingForCompanion() {
    return (
      this.mode === "scenario" &&
      this.scenario.awaitCompanionAt !== undefined &&
      this.time === this.scenario.awaitCompanionAt &&
      !isCompanionActive(this.sessionState)
    );
  }

  toggle() {
    if (this.time >= this.scenario.duration && this.mode === "scenario")
      this.reset();
    this.playing = !this.playing;
  }

  private cues() {
    const cues = this.scenario.cues;
    for (
      let cue = cues[this.cueIndex];
      cue && cue.at <= this.time;
      cue = cues[++this.cueIndex]
    ) {
      if (cue.type === "vehicle.set")
        this.send({ type: cue.type, patch: cue.patch });
      else this.send({ type: cue.type });
    }
  }

  private place() {
    const { lena, car, people } = this.scenario;
    this.world.lena = pose(lena, this.time, "Lena");
    this.world.car = pose(car, this.time, "Car");
    this.world.people = [
      ...people
        .filter((p) => this.time >= (p.path[0]?.[0] ?? 0))
        .map((p) => pose(p.path, this.time, p.id)),
      ...this.spawned,
    ];
  }

  spawn(direction: Direction, speed: number) {
    if (this.world.people.length >= 24) return;
    const { lena } = this.world;
    const angle = lena.heading + (directions.indexOf(direction) * Math.PI) / 4;
    const person = {
      id: `M${String(++this.serial).padStart(2, "0")}`,
      x: lena.x + Math.sin(angle) * 13,
      z: lena.z - Math.cos(angle) * 13,
      heading: angle + Math.PI,
      speed,
      moving: true,
    };
    this.spawned.push(person);
    this.world.people = [...this.world.people, person];
    this.sample();
  }

  tick(dt: number) {
    if (!this.playing) return;
    if (this.waitingForCompanion) {
      if (this.sessionState === "ENDED_BY_USER") this.playing = false;
      return;
    }
    const delta = Math.min(dt, 0.25) * this.speed;
    this.clock += delta;
    this.time += delta;
    const { lena } = this.world;
    if (this.mode === "free") {
      const dx = Number(this.keys.has("d")) - Number(this.keys.has("a"));
      const dz = Number(this.keys.has("s")) - Number(this.keys.has("w"));
      lena.moving = !!(dx || dz);
      if (lena.moving) {
        lena.heading = Math.atan2(dx, -dz);
        const step = (2.4 * delta) / Math.hypot(dx, dz);
        lena.x = clamp(lena.x + dx * step, -18, 18);
        lena.z = clamp(lena.z + dz * step, -16, 23);
      }
    } else {
      const gate = this.scenario.awaitCompanionAt;
      if (
        gate !== undefined &&
        !isCompanionActive(this.sessionState) &&
        this.time - delta < gate
      )
        this.time = Math.min(this.time, gate);
      this.time = Math.min(this.time, this.scenario.duration);
      this.place();
      this.cues();
      if (this.time === this.scenario.duration) this.playing = false;
    }
    for (const person of this.spawned) {
      person.x = clamp(
        person.x + Math.sin(person.heading) * person.speed * delta,
        -21,
        21,
      );
      person.z = clamp(
        person.z - Math.cos(person.heading) * person.speed * delta,
        -17,
        26,
      );
    }
    if (this.clock >= this.nextSample || !this.playing) this.sample();
  }

  private sample() {
    this.nextSample = this.clock + 0.18;
    const frame = this.source.sample(this.world, this.clock, this.signals);
    this.detections = frame.detections;
    const key = JSON.stringify(frame);
    if (key !== this.lastFrame && this.send(frame)) this.lastFrame = key;
  }

  receive(message: SimulationOutput) {
    if (message.type === "vehicle.signals") {
      const { ambientLux, headlights } = this.signals;
      this.signals = message.signals;
      if (
        ambientLux !== this.signals.ambientLux ||
        headlights !== this.signals.headlights
      )
        this.sample();
    }
    if (message.type === "scene.announce")
      this.latestEvent = `${message.urgency} · ${message.event.type.replaceAll("_", " ")}`;
    if (message.type === "session.drop") this.latestEvent = "Session dropped";
  }

  surroundings() {
    return {
      status: "available",
      lighting: this.signals.ambientLux < 25 ? "dark" : "lit",
      location: this.signals.location,
      simulated: true,
      landmark: "elevator",
      landmark_distance_m: Math.round(distance(this.world.lena, elevator)),
      person_count: this.signals.exteriorPersonCount,
      detections: this.detections,
      coverage_limit:
        "Four car cameras cover about 30 metres from the parked car.",
    };
  }
}
