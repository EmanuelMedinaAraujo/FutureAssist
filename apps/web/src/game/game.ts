import {
  type CameraName,
  type Detection,
  parkedSignals,
  type SessionState,
  type SimulationInput,
  type SimulationOutput,
  type VehicleSignals,
  type VoiceState,
} from "@night-companion/shared";
import {
  distance,
  type Occluder,
  type PerceptionSource,
  SimulatedPerception,
  type Walker,
  type World,
} from "../garage/perception";
import {
  bays,
  CAR_HALF,
  DRIVE,
  DRIVE_SECONDS,
  elevator,
  elevatorDoor,
  emptyBays,
  forwardPath,
  GARAGE,
  PARKED_HEADING,
  PILLAR_HALF,
  pillarLines,
  pillars,
  playerBay,
  REVERSE_RADIUS,
  reverseStart,
} from "./layout";

type Send = (message: SimulationInput) => boolean;
export type Phase = "intro" | "parked" | "exiting" | "walking" | "lift";

/** The lift cabin behind the doors in the north wall. */
export const LIFT = {
  door: { x: elevatorDoor.x, z: elevatorDoor.z + 0.45 },
  inside: { x: elevatorDoor.x, z: elevatorDoor.z - 1.05 },
  doorSeconds: 1.1,
};
export type View = "third" | "first";

const WALK = 1.55;
const RUN = 3.4;
const TURN = 2.3;
const RADIUS = 0.3;
const clamp = (n: number, min: number, max: number) =>
  Math.max(min, Math.min(max, n));
const wrap = (a: number) => Math.atan2(Math.sin(a), Math.cos(a));

/** Catmull-Rom position and tangent along the forward part of the drive-in. */
/** Where Lena stands after getting out: beside the driver door, on the car's left. */
export function exitPoint(car: { x: number; z: number }, heading: number) {
  const left = heading - Math.PI / 2;
  return {
    x: car.x + Math.sin(left) * 1.35 - Math.sin(heading) * 0.3,
    z: car.z - Math.cos(left) * 1.35 + Math.cos(heading) * 0.3,
  };
}

/** The walk from the driver door to the lift: out to the aisle, then north. */
export function liftRoute(
  car: { x: number; z: number },
  heading: number,
): { x: number; z: number }[] {
  const start = exitPoint(car, heading);
  const lane = 1.2;
  return [
    start,
    { x: lane + 1.4, z: start.z },
    { x: lane, z: start.z - 1.4 },
    { x: lane, z: elevator.z + 2.6 },
    { x: elevator.x, z: elevator.z + 0.7 },
  ];
}

function forwardPose(f: number) {
  const pts = forwardPath;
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

/**
 * The spline's own parameter runs faster on long segments, so map distance
 * travelled to it through an arc-length table: the car's speed then follows
 * the easing alone.
 */
const arcTable = (() => {
  const steps = 600;
  const lengths = [0];
  let prev = forwardPose(0);
  for (let i = 1; i <= steps; i++) {
    const next = forwardPose(i / steps);
    lengths.push(
      (lengths[i - 1] ?? 0) + Math.hypot(next.x - prev.x, next.z - prev.z),
    );
    prev = next;
  }
  return lengths;
})();
const FORWARD_LENGTH = arcTable[arcTable.length - 1] ?? 1;
function forwardAt(distanceFraction: number) {
  const target = clamp(distanceFraction, 0, 1) * FORWARD_LENGTH;
  let lo = 0;
  let hi = arcTable.length - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if ((arcTable[mid] ?? 0) < target) lo = mid;
    else hi = mid;
  }
  const a = arcTable[lo] ?? 0;
  const b = arcTable[hi] ?? a + 1;
  const u = (lo + (b > a ? (target - a) / (b - a) : 0)) / (arcTable.length - 1);
  return forwardPose(u);
}

/** Rolls in at garage speed (about 25 km/h), then brakes gently. */
const easeOut = (t: number) => 1 - (1 - clamp(t, 0, 1)) ** 1.6;
const easeInOut = (t: number) => {
  const c = clamp(t, 0, 1);
  return c * c * (3 - 2 * c);
};

type DrivePose = {
  x: number;
  z: number;
  heading: number;
  gear: "D" | "R";
  braking: boolean;
};

/**
 * Where the car is `t` seconds into the drive-in: forward past the bay, a
 * short stop to select reverse, then a quarter-circle back into E5.
 */
export function drivePose(t: number): DrivePose {
  const { forward, stop, arc, straight } = DRIVE;
  if (t < forward) {
    const p = forwardAt(easeOut(t / forward));
    return { ...p, gear: "D", braking: t > forward - 1.6 };
  }
  // Reverse arc: the centre of rotation sits R metres east of the stop point.
  const cx = reverseStart.x + REVERSE_RADIUS;
  const cz = reverseStart.z;
  if (t < forward + stop) {
    return {
      x: reverseStart.x,
      z: reverseStart.z,
      heading: 0,
      gear: t < forward + stop * 0.45 ? "D" : "R",
      braking: true,
    };
  }
  if (t < forward + stop + arc) {
    const theta = (easeInOut((t - forward - stop) / arc) * Math.PI) / 2;
    return {
      x: cx - REVERSE_RADIUS * Math.cos(theta),
      z: cz + REVERSE_RADIUS * Math.sin(theta),
      heading: -theta,
      gear: "R",
      braking: false,
    };
  }
  const f = easeOut((t - forward - stop - arc) / straight);
  return {
    x: cx + (playerBay.x - cx) * f,
    z: playerBay.z,
    heading: PARKED_HEADING,
    gear: "R",
    braking: f > 0.75,
  };
}

/** Wheelbase and steering ratio for turning path curvature into wheel angles. */
export const WHEELBASE = 3;
const STEERING_RATIO = 14;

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

/** What hides people from the car cameras: parked cars (1.45 m) and pillars. */
const occluders: Occluder[] = [
  ...parkedCars.map((car) => ({
    ...carBox(car.x, car.z, car.heading),
    height: 1.45,
  })),
  ...pillars.map((p) => ({
    minX: p.x - PILLAR_HALF,
    maxX: p.x + PILLAR_HALF,
    minZ: p.z - PILLAR_HALF,
    maxZ: p.z + PILLAR_HALF,
    height: GARAGE.ceiling,
  })),
];
const perception = () => new SimulatedPerception(elevator, occluders);

export type Stranger = Walker & {
  stage: "hidden" | "approach" | "leave" | "boarding" | "gone";
  speed: number;
  timer: number;
  /** Where Lena was when he appeared, and the aisle lane he follows in. */
  startZ: number;
  lane: number;
  /** Waypoints to his own car, and which parked car that is. */
  route: { x: number; z: number }[];
  car?: ParkedCar;
};

/**
 * The scripted follower: he appears this far behind Lena once she is on the
 * arrow to the lift, and closes to the nearer gap by the time she is
 * `beforeLift` metres from it, however fast she walks.
 */
export const FOLLOWER = { gap: 13, closest: 5.5, beforeLift: 6 };

/** Someone a tester spawned from the developer tools. */
export type Visitor = Walker & {
  speed: number;
  running: boolean;
  stage: "come" | "wait" | "go";
  timer: number;
  /** Where they came from and leave through, and how close they come. */
  home: { x: number; z: number };
  stopAt: number;
};

/**
 * Parked cars on the west side whose driver door opens into a gap without a
 * pillar, so a pedestrian can walk up to it.
 */
const boardableCars = parkedCars.filter(
  (car) =>
    car.id.startsWith("W") &&
    !pillarLines.some((z) => Math.abs(z - (car.z + 1.35)) < 0.5),
);

export class Game {
  phase: Phase = "intro";
  /** First person in the car, over the shoulder on foot; V toggles. */
  view: View = "first";
  sessionState: SessionState = "DRIVING";
  /** Mara's call state, for the car's centre display. */
  voiceState: VoiceState | "off" = "off";
  signals: VehicleSignals = { ...parkedSignals };
  world: World = this.freshWorld();
  carHeading = 0;
  carSpeed = 0;
  /** Front wheel angle (rad, + = right) and the matching steering-wheel angle. */
  wheelAngle = 0;
  steer = 0;
  gear: "D" | "R" | "P" = "D";
  braking = false;
  detections: Detection[] = [];
  /** The car cameras that can see Lena herself. */
  userCameras: readonly CameraName[] = [];
  /** Mara's call has moved to Lena's phone, so the car no longer speaks. */
  callOnPhone = false;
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
  /** The ending: Lena rides the lift. Doors 0 = closed, 1 = open. */
  liftDoors = 0;
  liftDone = false;
  private liftTime = 0;
  private liftInsideAt = 0;
  stranger: Stranger = this.freshStranger();
  visitors: Visitor[] = [];
  private visitorCount = 0;
  /** Monotonic counter so React can re-render the HUD only on visible changes. */
  version = 0;
  private source: PerceptionSource = perception();
  private nextSample = 0;
  private lastFrame = "";
  private lastFrameAt = -Infinity;
  private parkCueSent = 0;
  private parkAt = 0;

  constructor(private send: Send) {}

  private freshWorld(): World {
    const start = forwardPose(0);
    return {
      car: { x: start.x, z: start.z, heading: start.heading },
      lena: { id: "Lena", x: start.x, z: start.z, heading: 0, moving: false },
      people: [],
    };
  }

  private freshStranger(): Stranger {
    return {
      id: "P01",
      x: 0,
      z: GARAGE.maxZ - 2,
      heading: 0,
      moving: false,
      stage: "hidden",
      speed: 1.45,
      timer: 0,
      startZ: 0,
      lane: 0,
      route: [],
    };
  }

  /** Starts (or restarts) the mission from the drive-in. */
  start() {
    this.phase = "intro";
    this.sessionState = "DRIVING";
    this.world = this.freshWorld();
    this.carHeading = 0;
    this.carSpeed = 0;
    this.wheelAngle = this.steer = 0;
    this.gear = "D";
    this.braking = false;
    this.view = "first";
    this.stranger = this.freshStranger();
    this.visitors = [];
    this.source = perception();
    this.introTime = this.walkTime = this.clock = this.nextSample = 0;
    this.doorOpenUntil = 0;
    this.parkCueSent = 0;
    this.arrived = false;
    this.liftDoors = 0;
    this.liftDone = false;
    this.liftTime = this.liftInsideAt = 0;
    this.lastFrame = "";
    this.lastFrameAt = -Infinity;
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
    const step = exitPoint(this.world.car, this.carHeading);
    this.world.lena = {
      id: "Lena",
      x: step.x,
      z: step.z,
      // Reversed in, so the aisle is ahead of the car.
      heading: this.carHeading,
      moving: false,
    };
    this.view = "third";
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
    else if (this.phase === "lift") this.rideLift(dt);
    if (this.phase === "parked") this.park();
    if (this.doorOpenUntil && this.clock >= this.doorOpenUntil) {
      this.doorOpenUntil = 0;
      this.phase = "walking";
      this.send({ type: "vehicle.set", patch: { driverDoor: "closed" } });
      this.version++;
    }
    this.moveStranger(dt);
    this.moveVisitors(dt);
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
    this.introTime = Math.min(this.introTime + dt, DRIVE_SECONDS);
    const pose = drivePose(this.introTime);
    const prev = this.world.car;
    const moved = distance(prev, pose);
    this.carSpeed = moved / Math.max(dt, 1e-3);
    // Wheel angle from curvature: heading change per metre, signed by direction.
    const turned = wrap(pose.heading - this.carHeading);
    const direction = pose.gear === "R" ? -1 : 1;
    const target =
      moved > 1e-4
        ? clamp(
            Math.atan((WHEELBASE * turned) / (moved * direction)),
            -0.6,
            0.6,
          )
        : this.wheelAngle;
    this.wheelAngle += (target - this.wheelAngle) * Math.min(1, dt * 6);
    this.steer = clamp(this.wheelAngle * STEERING_RATIO * 0.42, -2.5, 2.5);
    if (pose.gear !== this.gear) {
      this.gear = pose.gear;
      this.send({ type: "vehicle.set", patch: { gear: pose.gear } });
      this.version++;
    }
    this.braking = pose.braking;
    this.world.car = { x: pose.x, z: pose.z, heading: pose.heading };
    this.carHeading = pose.heading;
    Object.assign(this.world.lena, {
      x: pose.x,
      z: pose.z,
      heading: pose.heading,
    });
    if (this.introTime >= DRIVE_SECONDS) {
      this.world.car = {
        x: playerBay.x,
        z: playerBay.z,
        heading: PARKED_HEADING,
      };
      this.carHeading = PARKED_HEADING;
      this.carSpeed = 0;
      this.braking = false;
      this.phase = "parked";
      this.version++;
    }
  }

  /** Gear P first, then ignition and headlights off, like a real stop. */
  private park() {
    // Straighten the wheel while parking.
    this.wheelAngle *= 0.9;
    this.steer = this.wheelAngle * STEERING_RATIO * 0.42;
    if (this.parkCueSent === 0) {
      this.parkCueSent = 1;
      this.gear = "P";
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

  /** The ending: the lift doors open, Lena steps in and they close. */
  enterLift() {
    if (this.phase !== "walking") return false;
    this.phase = "lift";
    this.view = "third";
    this.keys.clear();
    this.liftTime = this.liftInsideAt = 0;
    this.version++;
    return true;
  }

  private rideLift(dt: number) {
    this.liftTime += dt;
    const lena = this.world.lena;
    const opening = Math.min(1, this.liftTime / LIFT.doorSeconds);
    if (!this.liftInsideAt) {
      this.liftDoors = opening;
      // Walk to the doors, then into the cabin once they are mostly open.
      const atDoor = distance(lena, LIFT.door) < 0.12 || lena.z < LIFT.door.z;
      const target = atDoor && opening > 0.7 ? LIFT.inside : LIFT.door;
      const left = this.walkTowards(lena, target, dt);
      if (target === LIFT.inside && left < 0.05) {
        this.liftInsideAt = this.liftTime;
        lena.moving = false;
        this.version++;
      }
      return;
    }
    // Inside: turn round to face the doors, then they close.
    const since = this.liftTime - this.liftInsideAt;
    lena.heading = wrap(
      lena.heading + clamp(wrap(Math.PI - lena.heading), -TURN * dt, TURN * dt),
    );
    const closing = clamp((since - 0.9) / LIFT.doorSeconds, 0, 1);
    this.liftDoors = 1 - closing;
    if (
      closing >= 1 &&
      since > 0.9 + LIFT.doorSeconds + 0.6 &&
      !this.liftDone
    ) {
      this.liftDone = true;
      this.version++;
    }
  }

  /** Moves without collisions (the lift is outside the garage box). */
  private walkTowards(p: Walker, target: { x: number; z: number }, dt: number) {
    const dx = target.x - p.x;
    const dz = target.z - p.z;
    const d = Math.hypot(dx, dz);
    if (d < 0.02) {
      p.moving = false;
      return d;
    }
    const want = Math.atan2(dx, -dz);
    p.heading = wrap(
      p.heading + clamp(wrap(want - p.heading), -TURN * 2 * dt, TURN * 2 * dt),
    );
    const step = Math.min(d, WALK * 0.85 * dt);
    p.x += (dx / d) * step;
    p.z += (dz / d) * step;
    p.moving = true;
    return d - step;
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

  /** True if the car cameras would see someone standing at x, z. */
  private camerasSee(x: number, z: number) {
    return (
      perception().sample(
        {
          ...this.world,
          people: [{ id: "probe", x, z, heading: 0, moving: false }],
        },
        0,
      ).detections.length > 0
    );
  }

  /** Lena walks the arrow to the lift: in the aisle, north of her car. */
  private onLiftArrow() {
    const lena = this.world.lena;
    return (
      this.phase === "walking" &&
      Math.abs(lena.x) < GARAGE.aisleHalf - 0.2 &&
      lena.z < -0.3 &&
      lena.z > elevator.z + FOLLOWER.beforeLift + 2 &&
      Math.cos(lena.heading) > 0.3
    );
  }

  /**
   * A man walks up the aisle behind Lena, then turns back to his own car,
   * gets in and switches the lights on. He is harmless, but the walk lets the
   * car cameras report an approach and then a person moving away. He is
   * scripted for the demo: he appears once she is on the arrow to the lift,
   * in a lane the car cameras see, and his gap shrinks with her progress to
   * the lift (or with time, if she stops), so the warning always comes
   * before she arrives.
   */
  private moveStranger(dt: number) {
    const s = this.stranger;
    const lena = this.world.lena;
    if (s.stage === "hidden") {
      if (!this.onLiftArrow()) return;
      const lanes = [-2.4, -1.2, 0, 1.2, 2.4].sort(
        (a, b) => Math.abs(a - (lena.x - 1.2)) - Math.abs(b - (lena.x - 1.2)),
      );
      let spot: { x: number; z: number } | undefined;
      for (const gap of [FOLLOWER.gap, FOLLOWER.gap - 2, FOLLOWER.gap - 4]) {
        const z = Math.min(lena.z + gap, GARAGE.maxZ - 1.5);
        const x = lanes.find(
          (lane) =>
            this.camerasSee(lane, z) &&
            this.camerasSee(lane, lena.z + FOLLOWER.closest),
        );
        if (x !== undefined) {
          spot = { x, z };
          break;
        }
      }
      spot ??= { x: lanes[0] ?? 0, z: lena.z + FOLLOWER.gap };
      Object.assign(s, {
        ...spot,
        lane: spot.x,
        startZ: lena.z,
        heading: 0,
        stage: "approach",
        timer: 0,
        moving: true,
      });
      this.world.people = [...this.world.people, s];
      this.version++;
    }
    if (s.stage === "gone") return;
    s.timer += dt;
    if (s.stage === "boarding") {
      s.moving = false;
      if (s.timer > 0.9) {
        s.stage = "gone";
        this.world.people = this.world.people.filter((p) => p.id !== s.id);
        this.version++;
      }
      return;
    }
    if (s.stage === "approach") {
      const d = distance(s, lena);
      if (d < FOLLOWER.closest + 0.3 || s.timer > 30) {
        this.planRouteHome(s);
        this.version++;
      } else {
        // The gap he keeps shrinks with her walk to the lift, or with time.
        const leg = Math.max(1, s.startZ - (elevator.z + FOLLOWER.beforeLift));
        const progress = clamp((s.startZ - lena.z) / leg, 0, 1);
        const span = FOLLOWER.gap - FOLLOWER.closest;
        const gap = Math.max(
          FOLLOWER.closest - 0.5,
          Math.min(
            FOLLOWER.gap - progress * span,
            FOLLOWER.gap - 0.9 * s.timer,
          ),
        );
        // Stay in his lane, drifting to her side only near the end.
        const near = clamp((FOLLOWER.gap - gap) / span, 0, 1);
        const target = {
          x: clamp(s.lane + (lena.x - 1.2 - s.lane) * near * 0.5, -2.6, 2.6),
          z: lena.z + gap,
        };
        // Fast enough to keep that gap; a brisk walk at most when she runs.
        s.speed = clamp(1.3 + 1.8 * Math.max(0, s.z - target.z), 1.3, 5);
        this.stepTowards(s, target, dt, true);
        return;
      }
    }
    const next = s.route[0];
    if (!next) {
      // At his driver door: face the car, then get in.
      s.stage = "boarding";
      s.timer = 0;
      s.moving = false;
      s.heading = 0;
      this.version++;
      return;
    }
    if (this.stepTowards(s, next, dt, false) < 0.15) s.route.shift();
  }

  /**
   * Developer tools: a person enters the aisle behind Lena and walks up to
   * about 6 m, or runs up to about 2.5 m. They wait a moment, then leave
   * the way they came. The car cameras report them like anyone else.
   */
  spawnVisitor(pace: "walk" | "run") {
    const lena = this.world.lena;
    const inCar = this.phase === "intro" || this.phase === "parked";
    // Heading 0 faces north (-z). In the car, behind is the entrance (south).
    const facingNorth = inCar || Math.cos(lena.heading) >= 0;
    const behind = facingNorth ? 1 : -1;
    const running = pace === "run";
    const z = clamp(lena.z + behind * 16, GARAGE.minZ + 1.5, GARAGE.maxZ - 1.5);
    // Walk up the aisle lane the car cameras can see best, so the test shows
    // the real detection path; fall back to Lena's side of the aisle.
    const lanes = [-2.2, -1, 0.2, 1.4, 2.4].sort(
      (a, b) => Math.abs(a - lena.x) - Math.abs(b - lena.x),
    );
    const midZ = (z + lena.z) / 2;
    const x =
      lanes.find(
        (lane) => this.camerasSee(lane, z) && this.camerasSee(lane, midZ),
      ) ??
      lanes[0] ??
      0;
    this.visitorCount++;
    const v: Visitor = {
      id: `T${String(this.visitorCount).padStart(2, "0")}`,
      x,
      z,
      heading: behind > 0 ? 0 : Math.PI,
      moving: true,
      running,
      speed: running ? 3.4 : 1.4,
      stage: "come",
      timer: 0,
      home: { x, z },
      stopAt: running ? 2.5 : 6,
    };
    this.visitors = [...this.visitors, v];
    this.world.people = [...this.world.people, v];
    this.version++;
    return v;
  }

  private moveVisitors(dt: number) {
    if (!this.visitors.length) return;
    const lena = this.world.lena;
    const gone = new Set<string>();
    for (const v of this.visitors) {
      v.timer += dt;
      if (v.stage === "come") {
        // Straight up the lane towards her, then the last bit to her side.
        const target = {
          x: Math.abs(v.z - lena.z) > 3 ? v.home.x : clamp(lena.x, -2.6, 2.6),
          z: lena.z,
        };
        if (distance(v, lena) <= v.stopAt || v.timer > 20) {
          v.stage = "wait";
          v.timer = 0;
          v.moving = false;
          // Face her while waiting.
          v.heading = Math.atan2(lena.x - v.x, v.z - lena.z);
        } else this.stepTowards(v, target, dt, true);
      } else if (v.stage === "wait") {
        if (v.timer > 4) {
          v.stage = "go";
          v.timer = 0;
          v.running = false;
          v.speed = 1.5;
        }
      } else if (this.stepTowards(v, v.home, dt, true) < 0.3 || v.timer > 30)
        gone.add(v.id);
    }
    if (gone.size) {
      this.visitors = this.visitors.filter((v) => !gone.has(v.id));
      this.world.people = this.world.people.filter((p) => !gone.has(p.id));
      this.version++;
    }
  }

  /** Picks the nearest boardable car behind him and the path to its door. */
  private planRouteHome(s: Stranger) {
    // His car is a little further back, so he visibly turns round first.
    const candidates = boardableCars.filter((car) => car.z + 1.35 > s.z + 2.5);
    const pool = candidates.length ? candidates : boardableCars;
    const car = pool.reduce((best, c) =>
      Math.abs(c.z - s.z) < Math.abs(best.z - s.z) ? c : best,
    );
    // The gap on the driver side, between this car and the next bay.
    const gap = car.z + 1.35;
    s.car = car;
    s.route = [
      { x: s.x, z: s.z + 1.8 },
      { x: -2.7, z: gap },
      { x: -GARAGE.aisleHalf - 0.9, z: gap },
      { x: car.x - 0.55, z: gap },
    ];
    s.stage = "leave";
    s.speed = 1.3;
    s.timer = 0;
    s.moving = true;
  }

  /** Walks towards a point; returns the remaining distance. */
  private stepTowards(
    s: Walker & { speed: number },
    target: { x: number; z: number },
    dt: number,
    collide: boolean,
  ) {
    const dx = target.x - s.x;
    const dz = target.z - s.z;
    const d = Math.hypot(dx, dz);
    if (d < 0.05) {
      s.moving = false;
      return d;
    }
    s.moving = true;
    const want = Math.atan2(dx, -dz);
    s.heading = wrap(s.heading + wrap(want - s.heading) * Math.min(1, dt * 5));
    // Walk mostly where he faces so turns look natural.
    const facing = Math.max(0, Math.cos(wrap(want - s.heading)));
    const step = Math.min(d, s.speed * dt * (0.35 + 0.65 * facing));
    const mx = Math.sin(s.heading) * step;
    const mz = -Math.cos(s.heading) * step;
    if (collide) this.moveCircle(s, mx, mz);
    else {
      s.x += mx;
      s.z += mz;
    }
    return Math.hypot(target.x - s.x, target.z - s.z);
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
    this.userCameras = frame.userCameras ?? [];
    if (changed) this.version++;
    const key = JSON.stringify(frame);
    // Keep an unchanged view fresh for the server while Lena stands still.
    if (
      (key !== this.lastFrame || this.clock - this.lastFrameAt >= 1) &&
      this.send(frame)
    ) {
      this.lastFrame = key;
      this.lastFrameAt = this.clock;
    }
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
