import { describe, expect, it } from "vitest";
import { cameraFor, likelyCamera } from "./cameraShots";

const lena = { x: -6, z: 4, id: "lena", heading: 0, moving: false };
// Parked nose west, as in bay E5: front looks west, right looks north.
const car = { x: 0, z: 0, heading: -Math.PI / 2 };

describe("which camera still to show", () => {
  it("picks the detecting camera that sees the person most head-on", () => {
    const game = {
      world: {
        car,
        lena,
        people: [{ id: "P01", x: -6, z: -2, heading: 0, moving: true }],
      },
      detections: [
        { trackId: "P01", camera: "right" as const, distance: 6 },
        { trackId: "P01", camera: "front" as const, distance: 6 },
      ],
    };
    expect(cameraFor(game, "P01")).toBe("front");
    expect(likelyCamera(game)).toBe("front");
  });

  it("faces Lena when no one is detected", () => {
    const game = { world: { car, lena, people: [] }, detections: [] };
    expect(likelyCamera(game)).toBe("front");
    expect(
      likelyCamera({
        ...game,
        world: { ...game.world, lena: { ...lena, x: 0, z: -6 } },
      }),
    ).toBe("right");
  });
});
