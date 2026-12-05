import {
  cameras,
  type Detection,
  directions,
  type PerceptionFrame,
  type VehicleSignals,
} from "@night-companion/shared";

export type Point = { x: number; z: number };
export type Walker = Point & { id: string; heading: number; moving: boolean };
export type World = { lena: Walker; car: Point; people: Walker[] };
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

type History = {
  samples: { t: number; d: number; x: number; z: number }[];
  approaching: boolean;
  receding: boolean;
};

export class SimulatedPerception implements PerceptionSource {
  private history = new Map<string, History>();

  constructor(private readonly landmark = elevator) {}

  sample(
    world: World,
    seconds: number,
    signals?: VehicleSignals,
  ): PerceptionFrame {
    const detections: Detection[] = [];
    const visible = new Set<string>();
    for (const person of world.people) {
      // Four fixed cameras looking out from the car, with overlapping 112° fields of view.
      const views = cameras.filter((_, i) => {
        const heading = (i * Math.PI) / 2;
        const offset = i % 2 === 0 ? 1.9 : 0.92;
        const origin = {
          x: world.car.x + Math.sin(heading) * offset,
          z: world.car.z - Math.cos(heading) * offset,
        };
        const gap = bearing(origin, person) - heading;
        return (
          distance(origin, person) <= 30 &&
          Math.cos(gap) >= Math.cos((56 * Math.PI) / 180)
        );
      });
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
      position: { x: world.lena.x, z: world.lena.z },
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
