import { cameras } from "@night-companion/shared";
import { useSyncExternalStore } from "react";
import { bearing, cameraPose, type World } from "../garage/perception";

export type CameraName = (typeof cameras)[number];

export type ShotPerson = {
  trackId: string;
  distance_m: number;
  direction: string;
  approaching: boolean;
};

/** One still from a surround camera, with the people it detected marked. */
export type CameraShot = {
  id: number;
  /** One camera, or all four in a grid. */
  camera: CameraName | "all";
  /** JPEG data URL. */
  image: string;
  people: ShotPerson[];
  /** Lena herself is in the picture, marked “You”. */
  showsYou: boolean;
  /** Why it is on the phone: Mara was asked, or a warning shows who. */
  reason: "asked" | "warning";
  takenAt: number;
};

export type Exposure = Omit<CameraShot, "id" | "reason" | "takenAt"> & {
  camera: CameraName;
};
type Shooter = (camera: CameraName) => Promise<Exposure | undefined>;

/**
 * The 3D scene registers the function that renders a camera; the HUD and
 * Mara's tool read the latest still. Kept free of three so the main bundle
 * stays small.
 */
let shooter: Shooter | undefined;
let latest: CameraShot | undefined;
let enlarged = false;
let count = 0;
const listeners = new Set<() => void>();

export function registerShooter(next: Shooter) {
  shooter = next;
  return () => {
    if (shooter === next) shooter = undefined;
  };
}

type ShotGame = {
  detections: readonly {
    trackId: string;
    camera: CameraName;
    distance: number;
  }[];
  userCameras?: readonly CameraName[];
  world: World;
};

/**
 * Of the cameras that detected someone, the one that sees them most nearly
 * head-on: the fisheye detects at up to 95° off its axis, wider than the
 * still, so this keeps the person inside the picture.
 */
export function cameraFor(game: ShotGame, trackId: string) {
  const seen = game.detections.filter((d) => d.trackId === trackId);
  const person = game.world.people.find((p) => p.id === trackId);
  if (!person) return seen[0]?.camera;
  const offAxis = (camera: CameraName) => {
    const pose = cameraPose(game.world.car, cameras.indexOf(camera));
    const turn = bearing(pose, person) - pose.heading;
    return Math.abs(Math.atan2(Math.sin(turn), Math.cos(turn)));
  };
  return seen.map((d) => d.camera).sort((a, b) => offAxis(a) - offAxis(b))[0];
}

/**
 * The camera that sees the nearest detected person, otherwise the one
 * facing Lena, so "show me the cameras" shows what matters.
 */
export function likelyCamera(game: ShotGame): CameraName {
  const nearest = [...game.detections].sort(
    (a, b) => a.distance - b.distance,
  )[0];
  const camera = nearest && cameraFor(game, nearest.trackId);
  if (camera) return camera;
  const { car, lena } = game.world;
  // “Can you see me?”: the camera that sees her most head-on.
  const offAxis = (name: CameraName) => {
    const pose = cameraPose(car, cameras.indexOf(name));
    const turn = bearing(pose, lena) - pose.heading;
    return Math.abs(Math.atan2(Math.sin(turn), Math.cos(turn)));
  };
  const seeing = [...(game.userCameras ?? [])].sort(
    (a, b) => offAxis(a) - offAxis(b),
  )[0];
  if (seeing) return seeing;
  const towards = bearing(car, lena) - (car.heading ?? 0);
  const index = Math.round(towards / (Math.PI / 2));
  return cameras[((index % 4) + 4) % 4] ?? "rear";
}

export const isCameraName = (value: unknown): value is CameraName =>
  cameras.some((camera) => camera === value);

export async function takeShot(
  camera: CameraName,
  reason: CameraShot["reason"],
) {
  const exposure = await shooter?.(camera).catch(() => undefined);
  if (!exposure) return;
  latest = { ...exposure, id: ++count, reason, takenAt: Date.now() };
  enlarged = false;
  for (const listener of listeners) listener();
  return latest;
}

/** The grid of all four cameras: the two ends on top, the sides below. */
export const GRID_ORDER: readonly CameraName[] = [
  "front",
  "rear",
  "left",
  "right",
];

function loadImage(src: string) {
  return new Promise<HTMLImageElement>((resolve, reject) => {
    const image = new Image();
    image.onload = () => resolve(image);
    image.onerror = reject;
    image.src = src;
  });
}

/** All four surround cameras at once, as one 2 × 2 still. */
export async function takeAllShots(reason: CameraShot["reason"]) {
  const take = shooter;
  if (!take) return;
  const shots: Exposure[] = [];
  for (const camera of GRID_ORDER) {
    const shot = await take(camera).catch(() => undefined);
    if (shot) shots.push(shot);
  }
  if (!shots.length) return;
  const images = await Promise.all(shots.map((shot) => loadImage(shot.image)));
  const tile = {
    width: images[0]?.naturalWidth ?? 640,
    height: images[0]?.naturalHeight ?? 360,
  };
  const grid = document.createElement("canvas");
  grid.width = tile.width * 2;
  grid.height = tile.height * 2;
  const c = grid.getContext("2d");
  if (!c) return;
  c.fillStyle = "#05080b";
  c.fillRect(0, 0, grid.width, grid.height);
  images.forEach((image, i) => {
    c.drawImage(
      image,
      (i % 2) * tile.width,
      Math.floor(i / 2) * tile.height,
      tile.width,
      tile.height,
    );
  });
  // Thin gaps between the four pictures.
  c.fillStyle = "#05080b";
  c.fillRect(tile.width - 2, 0, 4, grid.height);
  c.fillRect(0, tile.height - 2, grid.width, 4);
  // Each person once, at their nearest reading.
  const people = new Map<string, ShotPerson>();
  for (const person of shots.flatMap((shot) => shot.people)) {
    const seen = people.get(person.trackId);
    if (!seen || person.distance_m < seen.distance_m)
      people.set(person.trackId, person);
  }
  latest = {
    camera: "all",
    image: grid.toDataURL("image/jpeg", 0.75),
    people: [...people.values()],
    showsYou: shots.some((shot) => shot.showsYou),
    id: ++count,
    reason,
    takenAt: Date.now(),
  };
  enlarged = false;
  for (const listener of listeners) listener();
  return latest;
}

export function clearShot() {
  if (!latest) return;
  latest = undefined;
  enlarged = false;
  for (const listener of listeners) listener();
}

/** Opens the latest still full size, or closes it; toggles by default. */
export function enlargeShot(open = !enlarged) {
  const next = open && Boolean(latest);
  if (next === enlarged) return false;
  enlarged = next;
  for (const listener of listeners) listener();
  return true;
}

export const isShotEnlarged = () => enlarged;

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function useCameraShot() {
  return useSyncExternalStore(subscribe, () => latest);
}

export function useShotEnlarged() {
  return useSyncExternalStore(subscribe, isShotEnlarged);
}
