import type { Point } from "../garage/perception";

/**
 * Level B2 of a city-centre garage. Metres; -z is north (towards the lifts).
 * A single driving aisle runs north–south with perpendicular bays on both sides.
 */
export const GARAGE = {
  minX: -10.6,
  maxX: 10.6,
  minZ: -19.2,
  maxZ: 30,
  ceiling: 3.1,
  aisleHalf: 3.4,
};

export const BAY_WIDTH = 2.7;
export const BAY_DEPTH = 5.6;
const firstBay = -11.4;
const bayCount = 13;

export type Bay = {
  id: string;
  side: -1 | 1;
  x: number;
  z: number;
  heading: number;
};

/** Bay centres; cars park nose-in, facing the side wall. */
export const bays: Bay[] = [-1, 1].flatMap((side) =>
  Array.from({ length: bayCount }, (_, i) => ({
    id: `${side < 0 ? "W" : "E"}${i + 1}`,
    side: side as -1 | 1,
    x: side * (GARAGE.aisleHalf + BAY_DEPTH / 2 + 0.2),
    z: firstBay + i * BAY_WIDTH,
    heading: (side * Math.PI) / 2,
  })),
);

/** E5 has no pillar at its entrance, so the car can reverse in cleanly. */
export const playerBay = bays.find((bay) => bay.id === "E5") as Bay;
/** Bays left empty: E6 beside the driver door, plus a few gaps for the walk. */
export const emptyBays = new Set(["E6", "W4", "W9", "E11", "E2"]);
/** Pillars stand on every third bay line, at the aisle edge. */
export const pillarLines = [-12.75, -4.65, 3.45, 11.55, 19.65];

export const elevator: Point = { x: 0, z: -17.4 };
export const elevatorDoor = { x: 0, z: -19.05 };
/**
 * The lift: an opening in the north wall, sliding doors set into the frame
 * and a cabin behind the wall.
 */
export const LIFT_SHAFT = {
  half: 1,
  height: 2.2,
  doorZ: GARAGE.minZ + 0.08,
  frameHalf: 2.1,
  cabin: { half: 1.1, depth: 2.2, height: 2.45 },
};

export const pillars: Point[] = [-1, 1].flatMap((side) =>
  pillarLines.map((z) => ({
    x: side * (GARAGE.aisleHalf + 0.35),
    z,
  })),
);
export const PILLAR_HALF = 0.35;

/**
 * Drive-in: down the ramp and along the aisle past E5, stop, then reverse
 * into the bay on a quarter circle and straighten up. Times in seconds.
 */
export const REVERSE_RADIUS = 3;
export const reverseStart = {
  x: 0.6,
  z: playerBay.z - REVERSE_RADIUS,
};
export const forwardPath: [number, number][] = [
  [1.7, 36],
  [1.7, 22],
  [1.3, 10],
  [0.6, 2],
  [reverseStart.x, reverseStart.z],
];
export const DRIVE = {
  forward: 9,
  stop: 0.9,
  arc: 3.4,
  straight: 1.9,
};
/** Reversed in, so the car ends nose out, facing the aisle (west). */
export const PARKED_HEADING = -Math.PI / 2;
export const DRIVE_SECONDS =
  DRIVE.forward + DRIVE.stop + DRIVE.arc + DRIVE.straight;

export const CAR_HALF = { length: 2.45, width: 0.98 };
