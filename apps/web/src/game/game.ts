import {
  type Detection,
  parkedSignals,
  type SessionState,
  type SimulationInput,
  type SimulationOutput,
  type VehicleSignals,
} from "@night-companion/shared";
import {
  distance,
  type PerceptionSource,
  SimulatedPerception,
  type Walker,
  type World,
} from "../garage/perception";
import {
  BAY_DEPTH,
  bays,
  CAR_HALF,
  DRIVE_SECONDS,
  drivePath,
  elevator,
  emptyBays,
  GARAGE,
  PILLAR_HALF,
  pillars,
  playerBay,
  strangerBay,
} from "./layout";

type Send = (message: SimulationInput) => boolean;
export type Phase = "intro" | "parked" | "exiting" | "walking";
export type View = "third" | "first";

const WALK = 1.55;
const RUN = 3.4;
const TURN = 2.3;
const RADIUS = 0.3;
const clamp = (n: number, min: number, max: number) =>
  Math.max(min, Math.min(max, n));
const wrap = (a: number) => Math.atan2(Math.sin(a), Math.cos(a));

/** Catmull-Rom position and tangent along the drive-in path. */
function drivePose(f: number) {
  const pts = drivePath;
  const n = pts.length - 1;
  const t = clamp(f, 0, 1) * n;
  const i = Math.min(Math.floor(t), n - 1);
  const u = t - i;
  const p = (k: number) => pts[clamp(k, 0, n)] as [number, number];
  const [p0, p1, p2, p3] = [p(i - 1), p(i), p(i + 1), p(i + 2)];
  const at = (a: number, b: number, c: number, d: number) =>
    0.5 *
    (2 * b +
      (-a + c) * u +
      (2 * a - 5 * b + 4 * c - d) * u * u +
      (-a + 3 * b - 3 * c + d) * u * u * u);
  const da = (a: number, b: number, c: number, d: number) =>
    0.5 *
    (-a +
      c +
      2 * (2 * a - 5 * b + 4 * c - d) * u +
      3 * (-a + 3 * b - 3 * c + d) * u * u);
  const x = at(p0[0], p1[0], p2[0], p3[0]);
  const z = at(p0[1], p1[1], p2[1], p3[1]);
  const dx = da(p0[0], p1[0], p2[0], p3[0]);
  const dz = da(p0[1], p1[1], p2[1], p3[1]);
  return { x, z, heading: Math.atan2(dx, -dz) };
}

/** Rolls in at speed, then brakes gently into the bay. */
const ease = (t: number) => {
  const c = clamp(t, 0, 1);
  return 1 - (1 - c) ** 2.4;
};

type Box = { minX: number; maxX: number; minZ: number; maxZ: number };
function carBox(x: number, z: number, heading: number): Box {
  const across = Math.abs(Math.sin(heading)) > 0.7;
  const hx = across ? CAR_HALF.length : CAR_HALF.width;
  const hz = across ? CAR_HALF.width : CAR_HALF.length;
  return { minX: x - hx, maxX: x + hx, minZ: z - hz, maxZ: z + hz };
}

export type ParkedCar = {
  id: string;
  x: number;
  z: number;
  heading: number;
  variant: number;
};

export const parkedCars: ParkedCar[] = bays
  .filter((bay) => bay !== playerBay && !emptyBays.has(bay.id))
  .map((bay, i) => ({
    id: bay.id,
    x: bay.x + (bay.side * 0.25 * ((i * 7) % 3)) / 2,
    z: bay.z + (((i * 5) % 3) - 1) * 0.12,
    heading: bay.heading,
    variant: (i * 5 + 3) % 7,
  }));

const obstacles: Box[] = [
  ...parkedCars.map((car) => carBox(car.x, car.z, car.heading)),
  ...pillars.map((p) => ({
    minX: p.x - PILLAR_HALF,
    maxX: p.x + PILLAR_HALF,
    minZ: p.z - PILLAR_HALF,
    maxZ: p.z + PILLAR_HALF,
  })),
];

export type Stranger = Walker & {
  stage: "hidden" | "approach" | "leave" | "gone";
  speed: number;
  timer: number;
};

export class Game {
  phase: Phase = "intro";
  view: View = "third";
  sessionState: SessionState = "DRIVING";
  signals: VehicleSignals = { ...parkedSignals };
  world: World = this.freshWorld();
  carHeading = 0;
  carSpeed = 0;
  detections: Detection[] = [];
  keys = new Set<string>();
  /** Mouse-look offsets in radians; yaw is added to Lena's heading in third person. */
  lookYaw = 0;
  lookPitch = -0.12;
  pointerLocked = false;
  paused = false;
  clock = 0;
  introTime = 0;
  walkTime = 0;
  doorOpenUntil = 0;
  arrived = false;
  stranger: Stranger = this.freshStranger();
  /** Monotonic counter so React can re-render the HUD only on visible changes. */
  version = 0;
  private source: PerceptionSource = new SimulatedPerception(elevator);
  private nextSample = 0;
  private lastFrame = "";
  private parkCueSent = 0;
  private parkAt = 0;

  constructor(private send: Send) {}

  private freshWorld(): World {
    const start = drivePose(0);
    return {
      car: { x: start.x, z: start.z },
      lena: { id: "Lena", x: start.x, z: start.z, heading: 0, moving: false },
      people: [],
    };
  }

  private freshStranger(): Stranger {
    return {
      id: "P01",
      x: strangerBay.x,
      z: strangerBay.z,
      heading: 0,
      moving: false,
      stage: "hidden",
      speed: 1.45,
      timer: 0,
    };
  }

  /** Starts (or restarts) the mission from the drive-in. */
  start() {
    this.phase = "intro";
    this.sessionState = "DRIVING";
    this.world = this.freshWorld();
    this.carHeading = 0;
    this.carSpeed = 0;
    this.stranger = this.freshStranger();
    this.source = new SimulatedPerception(elevator);
    this.introTime = this.walkTime = this.clock = this.nextSample = 0;
    this.doorOpenUntil = 0;
    this.parkCueSent = 0;
    this.arrived = false;
    this.lastFrame = "";
    this.lookYaw = 0;
    this.lookPitch = -0.12;
    this.keys.clear();
    this.send({ type: "simulation.reset" });
    this.send({
      type: "vehicle.set",
      patch: {
        gear: "D",
        ignition: true,
        headlights: true,
        driverDoor: "closed",
        interiorOccupancy: 1,
        locked: false,
        ambientLux: 8,
        hour: 23,
        location: "garage",
      },
    });
    this.sample();
    this.version++;
  }

  /** Skips the drive-in, e.g. for a quick replay. */
  skipIntro() {
    if (this.phase !== "intro") return;
    this.introTime = DRIVE_SECONDS;
  }

  get canExit() {
    return this.phase === "parked" && this.parkCueSent >= 2;
  }

  exitCar() {
    if (!this.canExit) return false;
    this.phase = "exiting";
    // The driver door is on the car's left; Lena steps out beside it.
    const left = this.carHeading - Math.PI / 2;
    this.world.lena = {
      id: "Lena",
      x:
        this.world.car.x +
        Math.sin(left) * 1.35 -
        Math.sin(this.carHeading) * 0.3,
      z:
        this.world.car.z -
        Math.cos(left) * 1.35 +
        Math.cos(this.carHeading) * 0.3,
      heading: this.carHeading + Math.PI,
      moving: false,
    };
    this.lookYaw = 0;
    this.doorOpenUntil = this.clock + 1.6;
    this.send({
      type: "vehicle.set",
      patch: { driverDoor: "open", interiorOccupancy: 0 },
    });
    this.version++;
    return true;
  }

  toggleView() {
    this.view = this.view === "third" ? "first" : "third";
    this.version++;
  }

  look(dx: number, dy: number) {
    if (this.phase === "walking" || this.phase === "exiting") {
      this.world.lena.heading = wrap(this.world.lena.heading + dx * 0.0024);
    } else {
      this.lookYaw = clamp(this.lookYaw + dx * 0.0024, -2.6, 2.6);
    }
    this.lookPitch = clamp(this.lookPitch - dy * 0.002, -0.9, 0.55);
  }

  /** Test hook: put Lena somewhere on foot. */
  teleport(x: number, z: number, heading = 0) {
    if (this.phase === "intro" || this.phase === "parked") return;
    Object.assign(this.world.lena, { x, z, heading });
    this.sample();
  }

  tick(rawDt: number) {
    if (this.paused) return;
    const dt = Math.min(rawDt, 0.1);
    this.clock += dt;
    if (this.phase === "intro") this.drive(dt);
    else if (this.phase === "exiting" || this.phase === "walking")
      this.walk(dt);
    if (this.phase === "parked") this.park();
    if (this.doorOpenUntil && this.clock >= this.doorOpenUntil) {
      this.doorOpenUntil = 0;
      this.phase = "walking";
      this.send({ type: "vehicle.set", patch: { driverDoor: "closed" } });
      this.version++;
    }
    this.moveStranger(dt);
    if (this.phase !== "intro" && this.phase !== "parked") {
      const close = distance(this.world.lena, elevator) < 2.4;
      if (close !== this.arrived) {
        this.arrived = close;
        this.version++;
      }
    }
    // Mouse look in the car slowly settles back to the windscreen.
    if (
      !this.pointerLocked &&
      (this.phase === "intro" || this.phase === "parked")
    )
      this.lookYaw *= 1 - Math.min(1, dt * 0.8);
    if (this.clock >= this.nextSample) this.sample();
  }

  private drive(dt: number) {
    this.introTime += dt;
    const f = ease(this.introTime / DRIVE_SECONDS);
    const pose = drivePose(f);
    const prev = this.world.car;
    this.carSpeed = distance(prev, pose) / Math.max(dt, 1e-3);
    this.world.car = { x: pose.x, z: pose.z };
    this.carHeading = pose.heading;
    Object.assign(this.world.lena, {
      x: pose.x,
      z: pose.z,
      heading: pose.heading,
    });
    if (this.introTime >= DRIVE_SECONDS) {
      this.world.car = { x: playerBay.x, z: playerBay.z };
      this.carHeading = playerBay.heading;
      this.carSpeed = 0;
      this.phase = "parked";
      this.introTime = DRIVE_SECONDS;
      this.version++;
    }
  }

  /** Gear P first, then ignition and headlights off, like a real stop. */
  private park() {
    if (this.parkCueSent === 0) {
      this.parkCueSent = 1;
      this.send({ type: "vehicle.set", patch: { gear: "P" } });
      this.parkAt = this.clock;
      this.version++;
    } else if (this.parkCueSent === 1 && this.clock - this.parkAt >= 1.2) {
      this.parkCueSent = 2;
      this.send({
        type: "vehicle.set",
        patch: { ignition: false, headlights: false },
      });
      this.version++;
    }
  }

  private walk(dt: number) {
    const lena = this.world.lena;
    if (this.phase === "walking") this.walkTime += dt;
    const k = this.keys;
    const forward =
      Number(k.has("w") || k.has("arrowup")) -
      Number(k.has("s") || k.has("arrowdown"));
    const sideways = Number(k.has("d")) - Number(k.has("a"));
    const turnKeys = Number(k.has("arrowright")) - Number(k.has("arrowleft"));
    const strafe = this.pointerLocked ? sideways : 0;
    const turn = turnKeys + (this.pointerLocked ? 0 : sideways);
    if (this.phase !== "walking") return;
    lena.heading = wrap(lena.heading + turn * TURN * dt);
    const speed = k.has("shift") ? RUN : WALK;
    const len = Math.hypot(forward, strafe);
    lena.moving = len > 0;
    (lena as Walker & { running?: boolean }).running =
      lena.moving && k.has("shift");
    if (!len) return;
    const back = forward < 0 && !strafe ? 0.55 : 1;
    const step = (speed * back * dt) / len;
    const h = lena.heading;
    const dx = (Math.sin(h) * forward + Math.cos(h) * strafe) * step;
    const dz = (-Math.cos(h) * forward + Math.sin(h) * strafe) * step;
    this.moveCircle(lena, dx, dz);
    if (this.lookYaw) this.lookYaw *= 1 - Math.min(1, dt * 3);
  }

  /** True if a point (e.g. the camera) is inside a car or pillar. */
  isBlocked(x: number, z: number, pad = 0.2) {
    return this.blockers().some(
      (b) =>
        x > b.minX - pad &&
        x < b.maxX + pad &&
        z > b.minZ - pad &&
        z < b.maxZ + pad,
    );
  }

  private blockers(): Box[] {
    return [
      ...obstacles,
      carBox(this.world.car.x, this.world.car.z, this.carHeading),
    ];
  }

  private moveCircle(p: { x: number; z: number }, dx: number, dz: number) {
    p.x = clamp(p.x + dx, GARAGE.minX + RADIUS, GARAGE.maxX - RADIUS);
    p.z = clamp(p.z + dz, GARAGE.minZ + 0.25 + RADIUS, GARAGE.maxZ - RADIUS);
    for (const b of this.blockers()) {
      const cx = clamp(p.x, b.minX, b.maxX);
      const cz = clamp(p.z, b.minZ, b.maxZ);
      const ox = p.x - cx;
      const oz = p.z - cz;
      const d = Math.hypot(ox, oz);
      if (d >= RADIUS) continue;
      if (d > 1e-4) {
        p.x = cx + (ox / d) * RADIUS;
        p.z = cz + (oz / d) * RADIUS;
      } else {
        // Inside the box: push out along the shallowest axis.
        const push = [
          [b.minX - RADIUS - p.x, 0],
          [b.maxX + RADIUS - p.x, 0],
          [0, b.minZ - RADIUS - p.z],
          [0, b.maxZ + RADIUS - p.z],
        ].sort(
          (a, c) =>
            Math.hypot(a[0] ?? 0, a[1] ?? 0) - Math.hypot(c[0] ?? 0, c[1] ?? 0),
        )[0] ?? [0, 0];
        p.x += push[0] ?? 0;
        p.z += push[1] ?? 0;
      }
    }
  }

  /**
   * A man walks from the far bays towards Lena, then turns off to his own car.
   * He is harmless, but the walk lets the car cameras report an approach.
   */
  private moveStranger(dt: number) {
    const s = this.stranger;
    const lena = this.world.lena;
    if (s.stage === "hidden") {
      if (this.phase !== "walking") return;
      if (this.walkTime < 3.5 && distance(lena, this.world.car) < 4) return;
      // Enter from the aisle behind her, on her left side when walking north.
      s.x = clamp(lena.x - 2.4, -2.6, 2.6);
      s.z = clamp(lena.z + 15, -8, GARAGE.maxZ - 2);
      s.stage = "approach";
      s.timer = 0;
      s.moving = true;
      this.world.people = [s];
      this.version++;
    }
    if (s.stage === "gone") return;
    s.timer += dt;
    let target: { x: number; z: number };
    if (s.stage === "approach") {
      target = { x: lena.x - 1.2, z: lena.z + 1 };
      const d = distance(s, lena);
      if (d < 5.5 || s.timer > 14) {
        s.stage = "leave";
        s.speed = 1.3;
        s.timer = 0;
        this.version++;
      }
    } else {
      // His car is in W7; he turns into the bay and stops beside it.
      target = {
        x: strangerBay.x + BAY_DEPTH / 2 - 0.4,
        z: strangerBay.z - 1.25,
      };
      if (s.timer > 0.5 && distance(s, target) < 0.35) {
        s.stage = "gone";
        s.moving = false;
        this.world.people = [];
        this.version++;
        return;
      }
    }
    const dx = target.x - s.x;
    const dz = target.z - s.z;
    const d = Math.hypot(dx, dz);
    if (d < 0.05) return;
    const want = Math.atan2(dx, -dz);
    s.heading = wrap(s.heading + wrap(want - s.heading) * Math.min(1, dt * 4));
    const step = Math.min(d, s.speed * dt);
    s.x += Math.sin(s.heading) * step;
    s.z -= Math.cos(s.heading) * step;
  }

  private sample() {
    this.nextSample = this.clock + 0.18;
    const frame = this.source.sample(this.world, this.clock, this.signals);
    frame.landmarkDistance = clamp(frame.landmarkDistance, 0, 150);
    if (frame.position)
      frame.position = {
        x: clamp(frame.position.x, -30, 30),
        z: clamp(frame.position.z, -30, 30),
      };
    const changed =
      frame.detections.length !== this.detections.length ||
      frame.detections.some(
        (d, i) =>
          d.distance_m !== this.detections[i]?.distance_m ||
          d.approaching !== this.detections[i]?.approaching,
      );
    this.detections = frame.detections;
    if (changed) this.version++;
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
      this.version++;
    }
  }

  get elevatorDistance() {
    return Math.round(distance(this.world.lena, elevator));
  }

  surroundings() {
    return {
      status: "available",
      lighting: this.signals.ambientLux < 25 ? "dark" : "lit",
      location: this.signals.location,
      simulated: true,
      landmark: "elevator",
      landmark_distance_m: this.elevatorDistance,
      person_count: this.signals.exteriorPersonCount,
      detections: this.detections,
      coverage_limit:
        "Four car cameras cover about 30 metres from the parked car.",
    };
  }
}
