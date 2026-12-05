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

export const playerBay = bays.find((bay) => bay.id === "E6") as Bay;
/** Bays left empty so the driver door can open and the walk has space. */
export const emptyBays = new Set(["E5", "W4", "W9", "E11", "E2"]);
export const strangerBay = bays.find((bay) => bay.id === "W7") as Bay;

export const elevator: Point = { x: 0, z: -17.4 };
export const elevatorDoor = { x: 0, z: -19.05 };

export const pillars: Point[] = [-1, 1].flatMap((side) =>
  [-12.75, -4.65, 3.45, 11.55, 19.65].map((z) => ({
    x: side * (GARAGE.aisleHalf + 0.35),
    z,
  })),
);
export const PILLAR_HALF = 0.35;

/** Drive-in path: down the ramp, along the aisle, then a right turn into E6. */
export const drivePath: [number, number][] = [
  [1.7, 36],
  [1.7, 22],
  [1.6, 10],
  [1.4, 4.2],
  [2.6, 2.4],
  [4.6, 2.0],
  [playerBay.x, playerBay.z],
];
export const DRIVE_SECONDS = 9;

export const CAR_HALF = { length: 2.3, width: 0.98 };
