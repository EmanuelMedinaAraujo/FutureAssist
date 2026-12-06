import { type Detection, directions } from "@night-companion/shared";
import { describe, expect, it } from "vitest";
import {
  relativeDirection,
  SimulatedPerception,
  type World,
} from "./perception";

const world: World = {
  lena: { x: 0, z: 0, id: "Lena", heading: 0, moving: false },
  car: { x: 0, z: 0 },
  people: [],
};
describe("walking-relative camera detections", () => {
  for (const [i, expected] of directions.entries()) {
    it(`rotates ${expected} with the walker, including across north`, () => {
      for (const heading of [0, 0.9, Math.PI, -Math.PI * 1.6]) {
        const angle = heading + (i * Math.PI) / 4;
        expect(
          relativeDirection(world.lena, heading, {
            x: Math.sin(angle),
            z: -Math.cos(angle),
          }),
        ).toBe(expected);
      }
    });
  }
  it("uses camera origin, overlap and range, with Lena as the distance origin", () => {
    const source = new SimulatedPerception();
    const people = [
      { x: 10, z: -10, id: "01", heading: 0, moving: false },
      { x: 0, z: 40, id: "02", heading: 0, moving: false },
    ];
    const frame = source.sample(
      { ...world, lena: { ...world.lena, x: 4, z: -7 }, people },
      0,
    );
    expect(frame.detections.map((p) => p.camera)).toEqual(["front", "right"]);
    expect(
      frame.detections.every(
        (d) =>
          d.trackId === "01" &&
          d.distance_m === 7 &&
          d.direction === "ahead_right",
      ),
    ).toBe(true);
  });
  it("requires a sustained closing trend, tolerates slower closing, clears on a stop and detects departure", () => {
    const source = new SimulatedPerception();
    let z = -18,
      t = 0;
    function samples(speed: number, count: number) {
      let result: Detection | undefined;
      for (let i = 0; i < count; i++) {
        result = source.sample(
          {
            ...world,
            people: [{ x: 0, z, id: "A", heading: 0, moving: true }],
          },
          t,
        ).detections[0];
        t += 0.2;
        z += speed * 0.2;
      }
      return result;
    }
    expect(samples(1, 4)?.approaching).toBe(false);
    expect(samples(1, 5)?.approaching).toBe(true);
    expect(samples(0.24, 9)?.approaching).toBe(true);
    expect(samples(0, 9)?.approaching).toBe(false);
    expect(samples(-1, 9)?.receding).toBe(true);
    source.sample(world, t);
    expect(samples(1, 1)?.approaching).toBe(false);
  });
});

describe("the way to the lift", () => {
  it("is to the right from the driver's seat, nose out of bay E5", async () => {
    const { PARKED_HEADING, playerBay } = await import("../game/layout");
    const seat = {
      x: playerBay.x,
      z: playerBay.z,
      id: "Lena",
      heading: PARKED_HEADING,
      moving: false,
    };
    const frame = new SimulatedPerception().sample(
      { lena: seat, car: { ...seat }, people: [] },
      0,
    );
    expect(frame.landmarkDirection).toMatch(/right/);
  });

  it("follows her as she turns", () => {
    const frame = new SimulatedPerception().sample(
      {
        ...world,
        // Facing north up the aisle towards the lift.
        lena: { ...world.lena, x: 1.8, z: 0, heading: 0 },
      },
      0,
    );
    expect(frame.landmarkDirection).toBe("ahead");
  });
});
