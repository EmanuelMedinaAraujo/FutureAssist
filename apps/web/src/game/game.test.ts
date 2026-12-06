import type { SimulationInput } from "@night-companion/shared";
import { describe, expect, it } from "vitest";
import { distance, inSight, relativeDirection } from "../garage/perception";
import { reversePaths } from "./carDisplay";
import { drivePose, FOLLOWER, Game, parkedCars } from "./game";
import {
  CAR_HALF,
  DRIVE,
  DRIVE_SECONDS,
  elevator,
  GARAGE,
  PILLAR_HALF,
  pillars,
  playerBay,
} from "./layout";

type Box = { minX: number; maxX: number; minZ: number; maxZ: number };

const pillarBoxes: Box[] = pillars.map((p) => ({
  minX: p.x - PILLAR_HALF,
  maxX: p.x + PILLAR_HALF,
  minZ: p.z - PILLAR_HALF,
  maxZ: p.z + PILLAR_HALF,
}));
const carBoxes: Box[] = parkedCars.map((car) => {
  const across = Math.abs(Math.sin(car.heading)) > 0.7;
  const hx = across ? CAR_HALF.length : CAR_HALF.width;
  const hz = across ? CAR_HALF.width : CAR_HALF.length;
  return {
    minX: car.x - hx,
    maxX: car.x + hx,
    minZ: car.z - hz,
    maxZ: car.z + hz,
  };
});

/** Distance between a box and the car's footprint, sampled along its outline. */
function clearance(x: number, z: number, heading: number, box: Box) {
  const fx = Math.sin(heading);
  const fz = -Math.cos(heading);
  const rx = Math.cos(heading);
  const rz = Math.sin(heading);
  let best = Number.POSITIVE_INFINITY;
  const steps = 24;
  for (let i = 0; i <= steps; i++) {
    const u = -1 + (2 * i) / steps;
    for (const [a, b] of [
      [u, 1],
      [u, -1],
      [1, u],
      [-1, u],
    ] as const) {
      const px = x + fx * a * CAR_HALF.length + rx * b * CAR_HALF.width;
      const pz = z + fz * a * CAR_HALF.length + rz * b * CAR_HALF.width;
      const dx = Math.max(box.minX - px, 0, px - box.maxX);
      const dz = Math.max(box.minZ - pz, 0, pz - box.maxZ);
      const inside =
        px > box.minX && px < box.maxX && pz > box.minZ && pz < box.maxZ;
      best = Math.min(best, inside ? -1 : Math.hypot(dx, dz));
    }
  }
  return best;
}

function newGame() {
  const sent: SimulationInput[] = [];
  const game = new Game((message) => {
    sent.push(message);
    return true;
  });
  game.start();
  return { game, sent };
}

describe("reverse parking", () => {
  it("rolls in at garage speed, never faster than 30 km/h", () => {
    let prev = drivePose(0);
    for (let t = 0.05; t <= DRIVE_SECONDS; t += 0.05) {
      const pose = drivePose(t);
      expect(Math.hypot(pose.x - prev.x, pose.z - prev.z) / 0.05).toBeLessThan(
        30 / 3.6,
      );
      prev = pose;
    }
  });

  it("keeps clear of every pillar and parked car on the way into the bay", () => {
    expect(DRIVE_SECONDS).toBeGreaterThan(5);
    let closest = Number.POSITIVE_INFINITY;
    for (let t = 0; t <= DRIVE_SECONDS; t += 0.05) {
      const pose = drivePose(t);
      for (const box of [...pillarBoxes, ...carBoxes])
        closest = Math.min(
          closest,
          clearance(pose.x, pose.z, pose.heading, box),
        );
      expect(Math.abs(pose.x)).toBeLessThan(GARAGE.maxX);
    }
    expect(closest).toBeGreaterThan(0.2);
  });

  it("ends nose out in the bay after reversing, with the wheel turned right", () => {
    const { game, sent } = newGame();
    let maxSteer = 0;
    let reversed = false;
    for (let i = 0; i < DRIVE_SECONDS * 60 + 10; i++) {
      game.tick(1 / 60);
      if (game.gear === "R") reversed = true;
      maxSteer = Math.max(maxSteer, game.steer);
    }
    expect(reversed).toBe(true);
    expect(maxSteer).toBeGreaterThan(1.5);
    expect(game.phase).toBe("parked");
    expect(game.world.car).toMatchObject({ x: playerBay.x, z: playerBay.z });
    expect(game.carHeading).toBeCloseTo(-Math.PI / 2);
    const gears = sent.flatMap((m) =>
      m.type === "vehicle.set" && m.patch.gear ? [m.patch.gear] : [],
    );
    expect(gears).toEqual(["D", "R", "P"]);
  });
});

describe("the stranger", () => {
  it("walks up behind Lena, then to his own car without crossing a pillar", () => {
    const { game } = newGame();
    game.skipIntro();
    for (let i = 0; i < 300 && !game.canExit; i++) game.tick(1 / 30);
    expect(game.exitCar()).toBe(true);
    expect(game.view).toBe("third");
    for (let i = 0; i < 60; i++) game.tick(1 / 30);
    // Walk into the aisle, then north towards the lift.
    game.world.lena.heading = -Math.PI / 2;
    game.keys.add("w");
    for (let i = 0; i < 90; i++) game.tick(1 / 30);
    game.world.lena.heading = 0;
    let approached = false;
    for (let i = 0; i < 30 * 40 && game.stranger.stage !== "gone"; i++) {
      game.tick(1 / 30);
      const s = game.stranger;
      if (s.stage === "hidden") continue;
      if (game.detections.some((d) => d.approaching)) approached = true;
      for (const box of pillarBoxes) {
        const inside =
          s.x > box.minX - 0.1 &&
          s.x < box.maxX + 0.1 &&
          s.z > box.minZ - 0.1 &&
          s.z < box.maxZ + 0.1;
        expect(inside).toBe(false);
      }
    }
    expect(approached).toBe(true);
    expect(game.stranger.stage).toBe("gone");
    expect(game.stranger.car?.id).toMatch(/^W/);
  });
});

describe("the scripted follower", () => {
  /** Lena on the arrow to the lift, walking, running or standing still. */
  function walkToLift(keys: string[]) {
    const { game } = newGame();
    game.skipIntro();
    for (let i = 0; i < 300 && !game.canExit; i++) game.tick(1 / 30);
    game.exitCar();
    for (let i = 0; i < 60; i++) game.tick(1 / 30);
    expect(game.stranger.stage).toBe("hidden");
    // Out of the door into the aisle; standing still, she stops on the arrow.
    game.teleport(1.2, keys.length ? 0.5 : -2, 0);
    for (const key of keys) game.keys.add(key);
    let warnedAt: number | undefined;
    for (let i = 0; i < 30 * 40 && warnedAt === undefined; i++) {
      game.tick(1 / 30);
      const behind = game.detections.find(
        (d) =>
          d.trackId === game.stranger.id &&
          d.approaching &&
          d.distance < 8 &&
          d.direction.startsWith("behind"),
      );
      if (behind) warnedAt = distance(game.world.lena, elevator);
    }
    return warnedAt;
  }

  it.each([
    ["walking", ["w"]],
    ["running", ["w", "shift"]],
    ["standing still", []],
  ])("comes up behind her before the lift when she is %s", (_, keys) => {
    const left = walkToLift(keys);
    expect(left).toBeDefined();
    expect(left).toBeGreaterThan(FOLLOWER.beforeLift - 3);
  });

  it("waits until she is on the arrow to the lift", () => {
    const { game } = newGame();
    game.skipIntro();
    for (let i = 0; i < 300 && !game.canExit; i++) game.tick(1 / 30);
    game.exitCar();
    for (let i = 0; i < 30 * 20; i++) game.tick(1 / 30);
    expect(game.stranger.stage).toBe("hidden");
  });
});

describe("camera line of sight", () => {
  const pillar = {
    minX: -0.35,
    maxX: 0.35,
    minZ: 4.65,
    maxZ: 5.35,
    height: 3.1,
  };
  const car = { minX: -1, maxX: 1, minZ: 1, maxZ: 3.5, height: 1.45 };
  it("cannot see through a pillar", () => {
    expect(inSight({ x: 0, z: 0 }, { x: 0, z: 10 }, [pillar])).toBe(false);
    expect(inSight({ x: 0, z: 0 }, { x: 3, z: 10 }, [pillar])).toBe(true);
  });
  it("loses a person behind a nearby car but sees a head over a car next to them", () => {
    expect(inSight({ x: 0, z: 0 }, { x: 0, z: 6 }, [car])).toBe(false);
    const nearPerson = { ...car, minZ: 8.6, maxZ: 9.6 };
    expect(inSight({ x: 0, z: 0 }, { x: 0, z: 10 }, [nearPerson])).toBe(true);
  });
});

describe("reverse guide lines", () => {
  it("curve towards the side the tail swings to", () => {
    const [left, right] = reversePaths(0.5);
    const first = (p: number[][]) => p[0] ?? [0, 0];
    const last = (p: number[][]) => p[p.length - 1] ?? [0, 0];
    // Wheels right (+) while reversing: the tail goes right (+x) and back (+y).
    expect(last(right)[0]).toBeGreaterThan((first(right)[0] ?? 0) + 0.5);
    expect(last(right)[1]).toBeGreaterThan(first(right)[1] ?? 0);
    expect(last(left)[0]).toBeGreaterThan((first(left)[0] ?? 0) + 0.5);
    const [straight] = reversePaths(0);
    expect(last(straight)[0]).toBeCloseTo(first(straight)[0] ?? 0);
  });

  it("match the turn the car really takes into the bay", () => {
    // During the reverse arc the wheels point right and the car's tail
    // swings east, towards bay E5.
    const { game } = newGame();
    const midArc = DRIVE.forward + DRIVE.stop + DRIVE.arc / 2;
    while (game.gear !== "R" || game.introTime < midArc) game.tick(1 / 60);
    expect(game.wheelAngle).toBeGreaterThan(0.2);
    expect(playerBay.x).toBeGreaterThan(game.world.car.x);
  });
});

describe("developer-tools visitors", () => {
  it("refreshes the last observation while the car and caller stand still", () => {
    const { game, sent } = newGame();
    game.skipIntro();
    for (let i = 0; i < 180; i++) game.tick(1 / 30);
    sent.length = 0;
    for (let i = 0; i < 90; i++) game.tick(1 / 30);
    const observations = sent.filter(({ type }) => type === "perception.frame");
    expect(observations.length).toBeGreaterThanOrEqual(2);
    expect(observations[0]).toEqual(observations.at(-1));
  });

  it("walk up where the car cameras see them, wait, then leave", () => {
    const { game, sent } = newGame();
    game.skipIntro();
    for (let i = 0; i < 300 && !game.canExit; i++) game.tick(1 / 30);
    const v = game.spawnVisitor("walk");
    expect(game.world.people.map((p) => p.id)).toContain(v.id);
    let approaching = false;
    let closest = Number.POSITIVE_INFINITY;
    for (let i = 0; i < 30 * 60 && game.visitors.length; i++) {
      game.tick(1 / 30);
      const d = game.detections.find((x) => x.trackId === v.id);
      if (d?.approaching) approaching = true;
      if (game.visitors.length)
        closest = Math.min(
          closest,
          Math.hypot(v.x - game.world.lena.x, v.z - game.world.lena.z),
        );
    }
    expect(approaching).toBe(true);
    expect(closest).toBeLessThan(8);
    expect(closest).toBeGreaterThan(5);
    expect(game.visitors).toHaveLength(0);
    expect(game.world.people.some((p) => p.id === v.id)).toBe(false);
    const frames = sent.filter((m) => m.type === "perception.frame");
    expect(
      frames.some(
        (m) =>
          m.type === "perception.frame" &&
          m.detections.some((d) => d.trackId === v.id && d.approaching),
      ),
    ).toBe(true);
  });

  it("appear behind Lena on foot, whichever way she walks the aisle", () => {
    for (const heading of [0, Math.PI]) {
      const { game } = newGame();
      game.skipIntro();
      for (let i = 0; i < 300 && !game.canExit; i++) game.tick(1 / 30);
      game.exitCar();
      for (let i = 0; i < 60; i++) game.tick(1 / 30);
      game.teleport(0, -4, heading);
      const v = game.spawnVisitor("walk");
      const lena = game.world.lena;
      expect(relativeDirection(lena, lena.heading, v)).toBe("behind");
    }
  });

  it("runs up from behind to within high-warning range", () => {
    const { game } = newGame();
    game.skipIntro();
    for (let i = 0; i < 300 && !game.canExit; i++) game.tick(1 / 30);
    const v = game.spawnVisitor("run");
    let nearApproach = false;
    for (let i = 0; i < 30 * 10; i++) {
      game.tick(1 / 30);
      const d = game.detections.find((x) => x.trackId === v.id);
      if (d?.approaching && d.distance < 8) nearApproach = true;
    }
    expect(nearApproach).toBe(true);
  });
});
