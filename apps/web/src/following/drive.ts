import type { FollowingFrame } from "@night-companion/shared";

type Point = readonly [x: number, z: number];
type Leg = {
  x: number;
  z: number;
  dx: number;
  dz: number;
  start: number;
  end: number;
};

function atIndex<T>(items: readonly T[], index: number): T {
  const item = items[index];
  if (item === undefined) throw new Error("Missing scripted route waypoint");
  return item;
}
const BLOCK = 48;
const SPEED = 11;
export const GAP = 20;
const GRID_START = -3;
const GRID_END = 6;
export const grid = Array.from(
  { length: GRID_END - GRID_START + 1 },
  (_, index) => (GRID_START + index) * BLOCK,
);

const beginning: Point[] = [
  [0, 40],
  [0, -48],
  [48, -48],
  [48, -96],
  [96, -96],
];
const home: Point[] = [...beginning, [240, -96], [240, -144]];
const station: Point[] = [
  ...beginning,
  [240, -96],
  [240, -48],
  [192, -48],
  [192, 0],
];
export const stationPosition: Point = [179, -11];

function route(points: Point[]) {
  const waypoints = [atIndex(points, 0)];
  const turns = [];
  let distance = 0;
  function add(point: Point) {
    const [x, z] = atIndex(waypoints, waypoints.length - 1);
    distance += Math.hypot(point[0] - x, point[1] - z);
    waypoints.push(point);
    return distance;
  }
  for (let i = 1; i < points.length - 1; i++) {
    const [x, z] = atIndex(points, i);
    const [px, pz] = atIndex(points, i - 1);
    const [nx, nz] = atIndex(points, i + 1);
    if ((px === x) === (nx === x)) continue;
    const a: Point = [x + 8 * Math.sign(px - x), z + 8 * Math.sign(pz - z)];
    const b: Point = [x + 8 * Math.sign(nx - x), z + 8 * Math.sign(nz - z)];
    add(a);
    for (let j = 1; j <= 12; j++) {
      const t = j / 12;
      const u = 1 - t;
      const arcDistance = add([
        u * u * a[0] + 2 * t * u * x + t * t * b[0],
        u * u * a[1] + 2 * t * u * z + t * t * b[1],
      ]);
      if (j === 12) turns.push(arcDistance);
    }
  }
  add(atIndex(points, points.length - 1));

  const legs: Leg[] = [];
  let start = 0;
  for (let i = 1; i < waypoints.length; i++) {
    const [x, z] = atIndex(waypoints, i - 1);
    const [nx, nz] = atIndex(waypoints, i);
    const length = Math.hypot(nx - x, nz - z);
    legs.push({
      x,
      z,
      dx: (nx - x) / length,
      dz: (nz - z) / length,
      start,
      end: start + length,
    });
    start += length;
  }
  return {
    distance,
    turns,
    at(progress: number, lane: number) {
      const leg =
        legs.find((segment) => progress < segment.end) ??
        atIndex(legs, legs.length - 1);
      const offset = progress - leg.start;
      return {
        x: leg.x + leg.dx * offset - leg.dz * lane,
        z: leg.z + leg.dz * offset + leg.dx * lane,
        heading: Math.atan2(leg.dx, leg.dz),
      };
    },
  };
}

const regular = route(home);
const detour = route(station);
const junction = atIndex(detour.turns, 2);
const forkApproach = junction + 118;
// The rear track continues straight while Lena takes the last right turn.
const departureStart = atIndex(detour.turns, 5) - 13;
const departure = detour.at(departureStart, 4.45);
const followerId = "grey-sedan";
export const mapRoutes = { home, station };

function laneAt(progress: number) {
  return Math.max(0, Math.min(1, (progress - 38) / 22));
}

export class Drive {
  seconds = 0;
  progress = 0;
  detouring = false;
  arrived = false;
  private nextSample = 0;

  get canReroute() {
    return this.progress < forkApproach && !this.detouring;
  }

  get player() {
    return this.path.at(this.progress, 1.65 + laneAt(this.progress) * 2.8);
  }

  get follower() {
    const progress = this.progress - GAP;
    if (this.detouring && progress >= departureStart) {
      return {
        x: departure.x - (progress - departureStart),
        z: departure.z,
        heading: -Math.PI / 2,
      };
    }
    return this.path.at(progress, 1.65 + laneAt(progress - 8) * 2.8);
  }

  get departed() {
    return this.detouring && this.progress - GAP >= departureStart + 8;
  }

  private get path() {
    return this.detouring ? detour : regular;
  }

  tick(dt: number): FollowingFrame | undefined {
    if (this.arrived) return;
    this.seconds += dt;
    this.progress = Math.min(this.path.distance, this.progress + dt * SPEED);
    this.arrived = this.progress >= this.path.distance;
    if (this.seconds < this.nextSample && !this.arrived) return;
    this.nextSample = this.seconds + 0.25;
    const turns = this.path.turns.filter(
      (turn) => turn < this.progress - GAP,
    ).length;
    return {
      type: "following.frame",
      seconds: this.seconds,
      turns,
      canReroute: this.canReroute,
      detourTurns: this.detouring ? Math.max(0, turns - 3) : 0,
      lane: laneAt(this.progress) >= 0.5 ? 1 : 0,
      rear: this.departed
        ? null
        : {
            trackId: followerId,
            gap: GAP,
            lane: laneAt(this.progress - GAP - 8) >= 0.5 ? 1 : 0,
          },
      departedTrack: this.departed ? followerId : undefined,
    };
  }
}
