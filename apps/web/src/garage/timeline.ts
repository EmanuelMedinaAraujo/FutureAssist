import { vehicleSettings } from "@night-companion/shared";
import { z } from "zod";
import { bearing, type Walker } from "./perception";

const path = z
  .array(
    z.tuple([
      z.number().nonnegative(),
      z.number().min(-23).max(23),
      z.number().min(-26).max(28),
    ]),
  )
  .min(1)
  .refine(
    (keys) => keys.every(([t], i) => i === 0 || t > (keys[i - 1]?.[0] ?? 0)),
    "Path times must increase",
  );
const timeline = z.object({
  id: z.string().regex(/^S[12356]$/),
  title: z.string().min(1),
  duration: z.number().positive(),
  awaitCompanionAt: z.number().positive().optional(),
  lena: path,
  car: path,
  people: z.array(z.object({ id: z.string().min(1), path })),
  cues: z.array(
    z.discriminatedUnion("type", [
      z.object({
        at: z.number().nonnegative(),
        type: z.literal("vehicle.set"),
        patch: vehicleSettings.partial(),
      }),
      z.object({
        at: z.number().nonnegative(),
        type: z.literal("simulation.drop"),
      }),
    ]),
  ),
});
export type Scenario = z.infer<typeof timeline>;
export function parseScenario(raw: unknown) {
  const value = timeline.parse(raw);
  if (
    (value.awaitCompanionAt !== undefined &&
      value.awaitCompanionAt >= value.duration) ||
    new Set(value.people.map((p) => p.id)).size !== value.people.length ||
    [value.car, value.lena, ...value.people.map((p) => p.path)].some((keys) =>
      keys.some(([t]) => t > value.duration),
    ) ||
    value.cues.some(
      (cue, i) =>
        cue.at > value.duration ||
        (i > 0 && cue.at < (value.cues[i - 1]?.at ?? 0)),
    )
  ) {
    throw new Error("Invalid scenario timing or duplicate track");
  }
  return value;
}
export function pose(keys: Scenario["lena"], t: number, id: string): Walker {
  const first = keys[0];
  if (!first) throw new Error("Expected path");
  let previous = first;
  let heading = 0;
  for (const next of keys.slice(1)) {
    const start = { x: previous[1], z: previous[2] };
    const end = { x: next[1], z: next[2] };
    const moved = start.x !== end.x || start.z !== end.z;
    if (moved) heading = bearing(start, end);
    if (t < next[0]) {
      const f = Math.max(0, (t - previous[0]) / (next[0] - previous[0]));
      return {
        id,
        x: start.x + (end.x - start.x) * f,
        z: start.z + (end.z - start.z) * f,
        heading,
        moving: moved && t >= previous[0],
      };
    }
    previous = next;
  }
  return { id, x: previous[1], z: previous[2], heading, moving: false };
}
