import {
  cameras,
  type Detection,
  directions,
  type PerceptionFrame,
  type VehicleSignals,
} from "@night-companion/shared";

export type Point = { x: number; z: number };
export type Walker = Point & { id: string; heading: number; moving: boolean };
/** The car's heading (0 = north) orients its cameras; it defaults to north. */
export type World = {
  lena: Walker;
  car: Point & { heading?: number };
  people: Walker[];
};
/** Something that blocks the cameras' view, e.g. a pillar or a parked car. */
export type Occluder = {
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
  height: number;
};
export const elevator: Point = { x: 1.8, z: -16 };
export const carBay: Point = { x: -0.5, z: 5 };
export const distance = (a: Point, b: Point) =>
  Math.hypot(a.x - b.x, a.z - b.z);
export const bearing = (from: Point, to: Point) =>
  Math.atan2(to.x - from.x, from.z - to.z);
export function relativeDirection(from: Point, heading: number, to: Point) {
  const index = Math.round((bearing(from, to) - heading) / (Math.PI / 4));
  return directions[((index % 8) + 8) % 8] ?? "ahead";
}

export interface PerceptionSource {
  sample(
    world: World,
    seconds: number,
    signals?: VehicleSignals,
  ): PerceptionFrame;
}

/** Surround cameras sit about a metre up; a person is seen if their head is. */
export const CAMERA_HEIGHT = 1;

/**
 * Where a surround camera sits and which way it looks: index 0..3 is front,
 * right, rear and left, at the bumpers and the mirrors.
 */
export function cameraPose(car: World["car"], index: number) {
  const heading = (car.heading ?? 0) + (index * Math.PI) / 2;
  const offset = index % 2 === 0 ? 1.9 : 0.92;
  return {
    x: car.x + Math.sin(heading) * offset,
    z: car.z - Math.cos(heading) * offset,
    heading,
  };
}
const HEAD_HEIGHT = 1.7;
/** Fisheye surround cameras: about 190° each, so four cover the full circle. */
const HALF_FOV = (95 * Math.PI) / 180;
const RANGE = 30;

/** Entry and exit of segment a→b through a box, as fractions of the segment. */
function crossing(a: Point, b: Point, box: Occluder) {
  let t0 = 0;
  let t1 = 1;
  for (const [from, delta, min, max] of [
    [a.x, b.x - a.x, box.minX, box.maxX],
    [a.z, b.z - a.z, box.minZ, box.maxZ],
  ] as const) {
    if (Math.abs(delta) < 1e-9) {
      if (from < min || from > max) return undefined;
      continue;
    }
    let near = (min - from) / delta;
    let far = (max - from) / delta;
    if (near > far) [near, far] = [far, near];
    t0 = Math.max(t0, near);
    t1 = Math.min(t1, far);
    if (t0 > t1) return undefined;
  }
  return [t0, t1] as const;
}

/**
 * True if the sight line from a camera to a person's head clears every
 * occluder. The line rises from camera to head height, so a parked car only
 * hides someone it stands well in front of; pillars always block.
 */
export function inSight(camera: Point, person: Point, occluders: Occluder[]) {
  return occluders.every((box) => {
    const hit = crossing(camera, person, box);
    if (!hit) return true;
    const lineHeight = CAMERA_HEIGHT + (HEAD_HEIGHT - CAMERA_HEIGHT) * hit[0];
    return lineHeight >= box.height;
  });
}

/** Lena is in her seat, or getting in or out of it. */
const insideCar = ({ lena, car }: World) => distance(lena, car) < 1.3;

type History = {
  samples: { t: number; d: number; x: number; z: number }[];
  approaching: boolean;
  receding: boolean;
};

export class SimulatedPerception implements PerceptionSource {
  private history = new Map<string, History>();

  constructor(
    private readonly landmark = elevator,
    private readonly occluders: Occluder[] = [],
  ) {}

  sample(
    world: World,
    seconds: number,
    signals?: VehicleSignals,
  ): PerceptionFrame {
    const detections: Detection[] = [];
    const visible = new Set<string>();
    // Four cameras on the car (front, right, rear, left) that only see what
    // is in range, in their field of view and not hidden.
    const seenBy = (target: Point) =>
      cameras.filter((_, i) => {
        const { heading, ...origin } = cameraPose(world.car, i);
        const gap = bearing(origin, target) - heading;
        return (
          distance(origin, target) <= RANGE &&
          Math.cos(gap) >= Math.cos(HALF_FOV) &&
          inSight(origin, target, this.occluders)
        );
      });
    for (const person of world.people) {
      const views = seenBy(person);
      if (!views.length) continue;
      visible.add(person.id);
      const d = distance(world.lena, person);
      const track: History = this.history.get(person.id) ?? {
        samples: [],
        approaching: false,
        receding: false,
      };
      const samples = track.samples;
      samples.push({ t: seconds, d, x: person.x, z: person.z });
      while (samples.length > 1 && (samples[1]?.t ?? seconds) <= seconds - 1)
        samples.shift();
      const first = samples[0];
      if (first && seconds - first.t >= 0.85) {
        const rate = (first.d - d) / (seconds - first.t);
        track.approaching = rate > (track.approaching ? 0.12 : 0.4);
        const outward =
          ((person.x - first.x) * (person.x - world.lena.x) +
            (person.z - first.z) * (person.z - world.lena.z)) /
          Math.max(d, 0.01);
        track.receding = rate < -0.4 && outward > 0.2;
      }
      this.history.set(person.id, track);
      for (const camera of views) {
        detections.push({
          trackId: person.id,
          camera,
          distance: d,
          distance_m: Math.round(d),
          direction: relativeDirection(world.lena, world.lena.heading, person),
          approaching: track.approaching,
          receding: track.receding,
        });
      }
    }
    for (const id of this.history.keys())
      if (!visible.has(id)) this.history.delete(id);
    return {
      type: "perception.frame",
      detections,
      landmarkDistance: distance(world.lena, this.landmark),
      // In the car Lena faces where the car does, so this is from her seat.
      landmarkDirection: relativeDirection(
        world.lena,
        world.lena.heading,
        this.landmark,
      ),
      position: { x: world.lena.x, z: world.lena.z },
      // Inside the car she is not on its outside cameras.
      userCameras: insideCar(world) ? [] : seenBy(world.lena),
      // Approximate the cameras' exposure to ambient light, lamps and headlights.
      cameraLuminance: signals
        ? Math.min(
            1,
            (signals.ambientLux + (signals.headlights ? 36 : 0) + 4) / 160,
          )
        : undefined,
    };
  }
}
