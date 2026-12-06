import * as THREE from "three";
import { voiceLevels } from "../voice/levels";
import type { Game } from "./game";
import { liftRoute, parkedCars, WHEELBASE } from "./game";
import {
  BAY_DEPTH,
  BAY_WIDTH,
  bays,
  CAR_HALF,
  elevator,
  GARAGE,
  PILLAR_HALF,
  pillars,
} from "./layout";

const W = 1024;
const H = 512;
/** The display mesh shows canvas rows 2–91 % and columns 1–96 %; keep a margin. */
const SAFE = {
  left: 0.05 * W,
  right: 0.95 * W,
  top: 0.06 * H,
  bottom: 0.87 * H,
};
const FONT = '"Overpass Variable", sans-serif';
const RED = "#ff4b3e";
const LAMP = "#eef3f5";
const YELLOW = "#ffb547";

const directionLabel: Record<string, string> = {
  ahead: "ahead",
  ahead_right: "ahead right",
  right: "on the right",
  behind_right: "behind right",
  behind: "behind",
  behind_left: "behind left",
  left: "on the left",
  ahead_left: "ahead left",
};

/**
 * Predicted tracks of the two rear corners for a reverse of a few metres, in
 * display space around the car centre (x right, y towards the tail, metres).
 * Each point is [x, y, distance travelled].
 */
export function reversePaths(
  wheelAngle: number,
): [[number, number, number][], [number, number, number][]] {
  const rearAxle = WHEELBASE / 2;
  const curvature = Math.tan(wheelAngle) / WHEELBASE;
  const paths: [[number, number, number][], [number, number, number][]] = [
    [],
    [],
  ];
  let ax = 0;
  let ay = rearAxle;
  let h = 0;
  for (let s = 0; s <= 3.2 + 1e-6; s += 0.1) {
    const fx = Math.sin(h);
    const fy = -Math.cos(h);
    const rx = Math.cos(h);
    const ry = Math.sin(h);
    const back = CAR_HALF.length - rearAxle;
    paths.forEach((path, i) => {
      const side = i === 0 ? -1 : 1;
      path.push([
        ax - fx * back + rx * side * CAR_HALF.width,
        ay - fy * back + ry * side * CAR_HALF.width,
        s,
      ]);
    });
    // Reversing: the axle moves backwards and the heading turns against the wheels.
    ax -= fx * 0.1;
    ay -= fy * 0.1;
    h -= curvature * 0.1;
  }
  return paths;
}

function roundRect(
  c: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
) {
  c.beginPath();
  c.roundRect(x, y, w, h, r);
}

/**
 * The car's centre display: a top-down surround view built from the four
 * cameras, plus what they currently detect. Draw it a few times a second.
 */
export class CarDisplay {
  readonly texture: THREE.CanvasTexture;
  private canvas = document.createElement("canvas");
  private ctx: CanvasRenderingContext2D | null;

  constructor() {
    this.canvas.width = W;
    this.canvas.height = H;
    this.ctx = this.canvas.getContext("2d");
    this.texture = new THREE.CanvasTexture(this.canvas);
    // This display mesh's UVs expect the canvas the right way up (flipY), unlike
    // the photo texture glTF shipped with.
    this.texture.flipY = true;
    this.texture.colorSpace = THREE.SRGBColorSpace;
    this.texture.anisotropy = 4;
    // Re-uploads stay cheap: no mipmap chain to rebuild on every redraw.
    this.texture.generateMipmaps = false;
    this.texture.minFilter = THREE.LinearFilter;
  }

  private lastKey = "";

  dispose() {
    this.texture.dispose();
  }

  /** Redraws only when something visible changed, or while a warning pulses. */
  draw(game: Game, now: number) {
    const c = this.ctx;
    if (!c) return;
    // Once Lena picks up her phone, the call is no longer in the car.
    const voice = game.callOnPhone ? "off" : game.voiceState;
    const pulsing =
      game.detections.some((d) => d.approaching) ||
      voice === "speaking" ||
      voice === "listening" ||
      voice === "connecting" ||
      // The route to the lift is animated.
      game.phase === "parked";
    const key = JSON.stringify([
      game.phase === "intro" ? 1 : 0,
      game.signals.ignition,
      game.signals.ambientLux < 25,
      game.gear,
      Math.round(game.world.car.x * 10),
      Math.round(game.world.car.z * 10),
      Math.round(game.carHeading * 50),
      Math.round(game.wheelAngle * 20),
      game.sessionState,
      voice,
      game.elevatorDistance,
      game.detections.map((d) => [d.trackId, d.distance_m, d.approaching]),
      game.world.people.map((p) => [Math.round(p.x * 5), Math.round(p.z * 5)]),
    ]);
    if (key === this.lastKey && !pulsing) return;
    this.lastKey = key;
    c.fillStyle = "#05080b";
    c.fillRect(0, 0, W, H);
    const awake = game.signals.ignition || game.phase !== "intro";
    if (!awake) return;
    const split = SAFE.left + (SAFE.right - SAFE.left) * 0.58;
    this.drawMap(c, game, now, split);
    this.drawPanel(c, game, split + 24, now);
    this.texture.needsUpdate = true;
  }

  private drawMap(
    c: CanvasRenderingContext2D,
    game: Game,
    now: number,
    right: number,
  ) {
    const { car } = game.world;
    const x0 = SAFE.left;
    const y0 = SAFE.top;
    const w = right - x0;
    const h = SAFE.bottom - y0;
    const range = 13;
    const k = h / (2 * range);
    c.save();
    roundRect(c, x0, y0, w, h, 22);
    c.clip();
    c.fillStyle = "#0b1116";
    c.fillRect(x0, y0, w, h);
    c.translate(x0 + w / 2, y0 + h / 2);
    // Car-up view: rotate the garage so the car's nose points up.
    c.rotate(-game.carHeading);
    const to = (x: number, z: number): [number, number] => [
      (x - car.x) * k,
      (z - car.z) * k,
    ];
    // Garage walls and the aisle.
    const [gx, gz] = to(GARAGE.minX, GARAGE.minZ);
    c.fillStyle = "#121a20";
    c.fillRect(
      gx,
      gz,
      (GARAGE.maxX - GARAGE.minX) * k,
      (GARAGE.maxZ - GARAGE.minZ) * k,
    );
    c.strokeStyle = "rgba(200,215,225,0.35)";
    c.lineWidth = 3;
    c.strokeRect(
      gx,
      gz,
      (GARAGE.maxX - GARAGE.minX) * k,
      (GARAGE.maxZ - GARAGE.minZ) * k,
    );
    // Bay lines.
    c.strokeStyle = "rgba(230,235,240,0.32)";
    c.lineWidth = 2;
    for (const bay of bays) {
      const inner = bay.side * GARAGE.aisleHalf;
      const outer = bay.side * (GARAGE.aisleHalf + BAY_DEPTH);
      for (const edge of [-1, 1]) {
        const z = bay.z + (edge * BAY_WIDTH) / 2;
        const [ax, az] = to(inner, z);
        const [bx, bz] = to(outer, z);
        c.beginPath();
        c.moveTo(ax, az);
        c.lineTo(bx, bz);
        c.stroke();
      }
    }
    // Parked cars and pillars, as the cameras' depth map would show them.
    c.fillStyle = "#3a444c";
    for (const parked of parkedCars) {
      c.save();
      c.translate(...to(parked.x, parked.z));
      c.rotate(parked.heading);
      roundRect(
        c,
        -CAR_HALF.width * k,
        -CAR_HALF.length * k,
        CAR_HALF.width * 2 * k,
        CAR_HALF.length * 2 * k,
        0.4 * k,
      );
      c.fill();
      c.restore();
    }
    c.fillStyle = "#8a959c";
    for (const p of pillars) {
      const [px, pz] = to(p.x - PILLAR_HALF, p.z - PILLAR_HALF);
      c.fillRect(px, pz, PILLAR_HALF * 2 * k, PILLAR_HALF * 2 * k);
    }
    // Once parked, the walk to the lift, like a navigation route.
    if (game.phase === "parked") {
      const route = liftRoute(car, game.carHeading);
      c.lineCap = "round";
      c.lineJoin = "round";
      c.strokeStyle = "rgba(255,181,71,0.28)";
      c.lineWidth = 18;
      c.beginPath();
      for (const point of route) c.lineTo(...to(point.x, point.z));
      c.stroke();
      c.strokeStyle = YELLOW;
      c.lineWidth = 8;
      c.setLineDash([3, 15]);
      c.lineDashOffset = -((now / 40) % 18);
      c.stroke();
      c.setLineDash([]);
    }
    // Lift.
    const [ex, ez] = to(elevator.x, elevator.z);
    c.fillStyle = YELLOW;
    c.beginPath();
    c.arc(ex, ez, 13, 0, Math.PI * 2);
    c.fill();
    c.save();
    c.translate(ex, ez);
    c.rotate(game.carHeading);
    c.fillStyle = "#111";
    c.font = `800 16px ${FONT}`;
    c.textAlign = "center";
    c.textBaseline = "middle";
    c.fillText("L", 0, 1);
    c.restore();
    c.restore();

    // Everything below is drawn in screen space, car centred, nose up.
    c.save();
    roundRect(c, x0, y0, w, h, 22);
    c.clip();
    const cx = x0 + w / 2;
    const cy = y0 + h / 2;
    // Camera coverage: four soft fans.
    for (let i = 0; i < 4; i++) {
      const a = (i * Math.PI) / 2 - Math.PI / 2;
      const g = c.createRadialGradient(cx, cy, 20, cx, cy, h * 0.7);
      g.addColorStop(0, "rgba(238,243,245,0.12)");
      g.addColorStop(1, "rgba(238,243,245,0)");
      c.fillStyle = g;
      c.beginPath();
      c.moveTo(cx, cy);
      c.arc(cx, cy, h * 0.7, a - 0.72, a + 0.72);
      c.closePath();
      c.fill();
    }
    // Reverse guide lines: where the rear corners will go with the wheels as
    // they are now (bicycle model about the rear axle). Wheels right while
    // reversing swing the tail right, so the lines curve right too.
    if (game.gear === "R") {
      const paths = reversePaths(game.wheelAngle);
      for (const [from, to, colour] of [
        [0, 0.6, RED],
        [0.6, 1.6, YELLOW],
        [1.6, 3.2, "#5ee08a"],
      ] as const) {
        c.strokeStyle = colour;
        c.lineWidth = 5;
        c.lineCap = "round";
        for (const path of paths) {
          c.beginPath();
          path.forEach(([x, y, s], i) => {
            if (s < from || s > to + 1e-6) return;
            const px = cx + x * k;
            const py = cy + y * k;
            if (i === 0 || (path[i - 1]?.[2] ?? 0) < from) c.moveTo(px, py);
            else c.lineTo(px, py);
          });
          c.stroke();
        }
      }
    }
    // Own car.
    c.fillStyle = "#e9eef1";
    roundRect(
      c,
      cx - CAR_HALF.width * k,
      cy - CAR_HALF.length * k,
      CAR_HALF.width * 2 * k,
      CAR_HALF.length * 2 * k,
      0.45 * k,
    );
    c.fill();
    c.fillStyle = LAMP;
    roundRect(c, cx - 0.7 * k, cy - 1.3 * k, 1.4 * k, 0.6 * k, 6);
    c.fill();
    c.restore();

    // People the cameras can see right now.
    c.save();
    c.translate(cx, cy);
    c.rotate(-game.carHeading);
    const seen = new Map<string, { approaching: boolean; distance: number }>();
    for (const d of game.detections) {
      const prev = seen.get(d.trackId);
      seen.set(d.trackId, {
        approaching: (prev?.approaching ?? false) || d.approaching,
        distance: d.distance_m,
      });
    }
    for (const person of game.world.people) {
      const info = seen.get(person.id);
      if (!info) continue;
      const [px, py] = to(person.x, person.z);
      const colour = info.approaching ? RED : "#f4f4f4";
      if (info.approaching) {
        c.strokeStyle = "rgba(255,90,74,0.55)";
        c.lineWidth = 4;
        c.beginPath();
        c.arc(px, py, 20 + ((now / 60) % 16), 0, Math.PI * 2);
        c.stroke();
      }
      c.fillStyle = colour;
      c.beginPath();
      c.arc(px, py, 12, 0, Math.PI * 2);
      c.fill();
      c.save();
      c.translate(px, py);
      c.rotate(game.carHeading);
      c.font = `800 22px ${FONT}`;
      c.textAlign = "left";
      c.textBaseline = "middle";
      c.fillText(`${info.distance} m`, 18, 0);
      c.restore();
    }
    c.restore();
    c.fillStyle = "rgba(230,240,245,0.85)";
    c.font = `800 20px ${FONT}`;
    c.textAlign = "left";
    c.textBaseline = "top";
    c.fillText(
      game.gear === "R" ? "Rear view" : "Surround view",
      x0 + 18,
      y0 + 14,
    );
  }

  private drawPanel(
    c: CanvasRenderingContext2D,
    game: Game,
    x: number,
    now: number,
  ) {
    if (
      game.voiceState !== "off" &&
      !game.callOnPhone &&
      game.sessionState !== "ESCALATING"
    ) {
      this.drawMara(c, game, x, now);
      return;
    }
    const right = SAFE.right;
    let y = SAFE.top + 6;
    const line = (text: string, size: number, colour: string, gap = 10) => {
      c.fillStyle = colour;
      c.font = `${size >= 34 ? "900" : "600"} ${size}px ${FONT}`;
      c.textAlign = "left";
      c.textBaseline = "top";
      c.fillText(text, x, y, right - x);
      y += size + gap;
    };
    line("Level B2", 40, "#ffffff", 6);
    line("Altstadt Garage · 23:47", 20, "#9fb0ba", 22);

    const dark = game.signals.ambientLux < 25;
    line(dark ? "Dark · low light" : "Lit", 22, dark ? YELLOW : "#cfe8d4");
    const people = new Map<string, (typeof game.detections)[number]>();
    for (const d of game.detections) people.set(d.trackId, d);
    const nearest = [...people.values()].sort(
      (a, b) => a.distance - b.distance,
    )[0];
    if (!nearest) {
      line("Cameras: no one in view", 22, "#cfe8d4", 18);
    } else {
      line(
        `Cameras: ${people.size} ${people.size === 1 ? "person" : "people"}`,
        22,
        "#ffffff",
      );
      line(
        `${nearest.distance_m} m ${directionLabel[nearest.direction] ?? ""}`,
        30,
        nearest.approaching ? RED : "#ffffff",
        4,
      );
      line(
        nearest.approaching
          ? "approaching"
          : nearest.receding
            ? "moving away"
            : "not approaching",
        22,
        nearest.approaching ? RED : "#9fb0ba",
        18,
      );
    }
    line(
      game.phase === "parked"
        ? `Route to the lift: ${game.elevatorDistance} m`
        : `Lift ${game.elevatorDistance} m`,
      22,
      YELLOW,
      18,
    );
    const state = game.sessionState;
    const status =
      state === "COMPANION_PHONE" || (game.callOnPhone && state === "RESOLVED")
        ? "Mara is on your phone"
        : state === "COMPANION_CAR"
          ? "Mara is on the call"
          : state === "OFFERED"
            ? "Mara is offering company"
            : state === "GUARD_MODE" || state === "ASSESSING"
              ? "Guard mode · watching"
              : state === "ESCALATING"
                ? "Alerting your contacts"
                : game.gear === "R"
                  ? "Parking assistant"
                  : "";
    if (status) {
      c.fillStyle = "rgba(238,243,245,0.1)";
      roundRect(c, x - 10, SAFE.bottom - 58, right - x + 10, 46, 12);
      c.fill();
      c.fillStyle = "#eef3f5";
      c.font = `650 22px ${FONT}`;
      c.textBaseline = "middle";
      c.fillText(status, x + 4, SAFE.bottom - 35, right - x - 10);
    }
  }

  /**
   * Mara on the call takes over the side panel: an amber orb that breathes
   * while she listens and pulses with her voice, then the essentials.
   */
  private drawMara(
    c: CanvasRenderingContext2D,
    game: Game,
    x: number,
    now: number,
  ) {
    const right = SAFE.right;
    const mid = (x + right) / 2;
    const state = game.voiceState;
    const level = state === "speaking" ? Math.max(0.2, voiceLevels.agent()) : 0;
    const breathing = 0.5 + 0.5 * Math.sin(now / 520);
    c.save();
    c.textBaseline = "alphabetic";
    c.textAlign = "left";
    c.fillStyle = "#ffffff";
    c.font = `900 30px ${FONT}`;
    c.fillText("Level B2", x, SAFE.top + 32);
    c.fillStyle = YELLOW;
    c.font = `700 26px ${FONT}`;
    c.fillText(`Lift ${game.elevatorDistance} m`, x, SAFE.top + 66);

    // The orb.
    const cy = SAFE.top + 178;
    const glow = state === "speaking" ? level : breathing * 0.4;
    const radius = 50 + glow * 12;
    const halo = c.createRadialGradient(mid, cy, radius * 0.4, mid, cy, 130);
    halo.addColorStop(0, `rgba(255,181,71,${(0.35 + glow * 0.4).toFixed(3)})`);
    halo.addColorStop(1, "rgba(255,181,71,0)");
    c.fillStyle = halo;
    c.beginPath();
    c.arc(mid, cy, 130, 0, Math.PI * 2);
    c.fill();
    if (state === "speaking") {
      // Ripples move out while she talks.
      for (let i = 0; i < 3; i++) {
        const t = (now / 1400 + i / 3) % 1;
        c.strokeStyle = `rgba(255,181,71,${(0.5 * (1 - t)).toFixed(3)})`;
        c.lineWidth = 3;
        c.beginPath();
        c.arc(mid, cy, radius + 8 + t * 44, 0, Math.PI * 2);
        c.stroke();
      }
    }
    const body = c.createRadialGradient(
      mid - radius * 0.3,
      cy - radius * 0.35,
      radius * 0.1,
      mid,
      cy,
      radius,
    );
    body.addColorStop(0, "#fff1d6");
    body.addColorStop(0.45, YELLOW);
    body.addColorStop(1, state === "connecting" ? "#7a5a2a" : "#c9861f");
    c.fillStyle = body;
    c.beginPath();
    c.arc(mid, cy, radius, 0, Math.PI * 2);
    c.fill();

    c.textAlign = "center";
    c.fillStyle = YELLOW;
    c.font = `900 46px ${FONT}`;
    c.fillText("Mara", mid, cy + 122);
    c.fillStyle = LAMP;
    c.font = `700 30px ${FONT}`;
    c.fillText(
      state === "speaking"
        ? "speaking"
        : state === "connecting"
          ? "connecting…"
          : "listening",
      mid,
      cy + 158,
    );

    // One line from the cameras.
    const nearest = [...game.detections].sort(
      (a, b) => a.distance - b.distance,
    )[0];
    c.font = `700 24px ${FONT}`;
    c.fillStyle = nearest?.approaching ? RED : "#cfe8d4";
    c.fillText(
      nearest
        ? `${nearest.distance_m} m ${directionLabel[nearest.direction] ?? ""}${nearest.approaching ? " · approaching" : ""}`
        : "Cameras: no one in view",
      mid,
      SAFE.bottom - 10,
      right - x,
    );
    c.restore();
  }
}
