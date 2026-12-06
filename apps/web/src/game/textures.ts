import * as THREE from "three";

const cache = new Map<string, THREE.Texture>();

function canvasTexture(
  key: string,
  width: number,
  height: number,
  draw: (c: CanvasRenderingContext2D) => void,
  repeat?: [number, number],
  color = true,
) {
  const cached = cache.get(key);
  if (cached) return cached;
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const c = canvas.getContext("2d");
  if (!c) throw new Error("Canvas 2D is unavailable");
  draw(c);
  const texture = new THREE.CanvasTexture(canvas);
  if (color) texture.colorSpace = THREE.SRGBColorSpace;
  texture.anisotropy = 8;
  if (repeat) {
    texture.wrapS = texture.wrapT = THREE.RepeatWrapping;
    texture.repeat.set(...repeat);
  }
  cache.set(key, texture);
  return texture;
}

/** Deterministic pseudo-random numbers so textures look the same every load. */
function random(seed: number) {
  let s = seed;
  return () => {
    s = (s * 16807) % 2147483647;
    return (s - 1) / 2147483646;
  };
}

function speckle(
  c: CanvasRenderingContext2D,
  w: number,
  h: number,
  base: [number, number, number],
  seed: number,
  stains = 40,
) {
  const rnd = random(seed);
  c.fillStyle = `rgb(${base.join(",")})`;
  c.fillRect(0, 0, w, h);
  // Large soft stains: oil, water marks and tyre wear.
  for (let i = 0; i < stains; i++) {
    const x = rnd() * w;
    const y = rnd() * h;
    const r = 20 + rnd() * 140;
    const g = c.createRadialGradient(x, y, 0, x, y, r);
    const dark = rnd() < 0.7;
    const a = 0.05 + rnd() * 0.12;
    g.addColorStop(
      0,
      dark ? `rgba(0,0,0,${a})` : `rgba(255,255,255,${a * 0.6})`,
    );
    g.addColorStop(1, "rgba(0,0,0,0)");
    c.fillStyle = g;
    c.fillRect(x - r, y - r, r * 2, r * 2);
  }
  // Fine aggregate.
  const img = c.getImageData(0, 0, w, h);
  for (let i = 0; i < img.data.length; i += 4) {
    const n = (rnd() - 0.5) * 26;
    img.data[i] = (img.data[i] ?? 0) + n;
    img.data[i + 1] = (img.data[i + 1] ?? 0) + n;
    img.data[i + 2] = (img.data[i + 2] ?? 0) + n;
  }
  c.putImageData(img, 0, 0);
}

export const concreteFloor = () =>
  canvasTexture(
    "floor",
    512,
    512,
    (c) => speckle(c, 512, 512, [92, 94, 94], 7, 60),
    [10, 22],
  );

export const floorRoughness = () =>
  canvasTexture(
    "floor-rough",
    256,
    256,
    (c) => {
      const rnd = random(19);
      c.fillStyle = "#d8d8d8";
      c.fillRect(0, 0, 256, 256);
      // Wet patches reflect more: darker roughness.
      for (let i = 0; i < 26; i++) {
        const x = rnd() * 256;
        const y = rnd() * 256;
        const r = 10 + rnd() * 60;
        const g = c.createRadialGradient(x, y, 0, x, y, r);
        g.addColorStop(0, "rgba(40,40,40,0.85)");
        g.addColorStop(1, "rgba(40,40,40,0)");
        c.fillStyle = g;
        c.fillRect(x - r, y - r, r * 2, r * 2);
      }
    },
    [6, 14],
    false,
  );

export const concreteWall = () =>
  canvasTexture(
    "wall",
    512,
    512,
    (c) => {
      speckle(c, 512, 512, [128, 130, 128], 3, 30);
      // Formwork seams.
      c.strokeStyle = "rgba(0,0,0,0.18)";
      c.lineWidth = 2;
      for (let x = 0; x <= 512; x += 128) {
        c.beginPath();
        c.moveTo(x, 0);
        c.lineTo(x, 512);
        c.stroke();
      }
      // Drip marks from the ceiling.
      const rnd = random(11);
      for (let i = 0; i < 40; i++) {
        const x = rnd() * 512;
        const g = c.createLinearGradient(0, 0, 0, 200 + rnd() * 200);
        g.addColorStop(0, "rgba(40,36,30,0.25)");
        g.addColorStop(1, "rgba(40,36,30,0)");
        c.fillStyle = g;
        c.fillRect(x, 0, 2 + rnd() * 5, 400);
      }
    },
    [4, 1],
  );

export const ceilingTexture = () =>
  canvasTexture(
    "ceiling",
    256,
    256,
    (c) => speckle(c, 256, 256, [70, 72, 72], 23, 20),
    [8, 16],
  );

/** Pillar: grey concrete, a dark level band edged in amber, hazard stripes. */
export const pillarTexture = (level: string) =>
  canvasTexture(`pillar-${level}`, 256, 512, (c) => {
    speckle(c, 256, 512, [150, 150, 146], 5, 10);
    c.fillStyle = "#18222b";
    c.fillRect(0, 150, 256, 140);
    c.fillStyle = "#ffb547";
    c.fillRect(0, 150, 256, 10);
    c.fillRect(0, 280, 256, 10);
    c.fillStyle = "#f4f4ef";
    c.font = "bold 110px Anton, Impact, sans-serif";
    c.textAlign = "center";
    c.textBaseline = "middle";
    c.fillText(level, 128, 224);
    c.save();
    c.beginPath();
    c.rect(0, 430, 256, 82);
    c.clip();
    c.fillStyle = "#f2c230";
    c.fillRect(0, 430, 256, 82);
    c.fillStyle = "#151515";
    for (let x = -100; x < 300; x += 52) {
      c.beginPath();
      c.moveTo(x, 512);
      c.lineTo(x + 26, 512);
      c.lineTo(x + 108, 430);
      c.lineTo(x + 82, 430);
      c.fill();
    }
    c.restore();
  });

export function signTexture(
  text: string,
  {
    bg = "#0d5c3a",
    fg = "#ecfff3",
    width = 512,
    height = 160,
    font = "bold 84px Anton, Impact, sans-serif",
  } = {},
) {
  return canvasTexture(
    `sign-${text}-${bg}-${fg}-${width}`,
    width,
    height,
    (c) => {
      c.fillStyle = bg;
      c.fillRect(0, 0, width, height);
      c.fillStyle = fg;
      c.font = font;
      c.textAlign = "center";
      c.textBaseline = "middle";
      c.fillText(text, width / 2, height / 2 + 4);
    },
  );
}

/** Painted floor markings: white text on transparent background. */
export function floorText(text: string) {
  return canvasTexture(`floor-${text}`, 256, 128, (c) => {
    c.clearRect(0, 0, 256, 128);
    c.fillStyle = "rgba(235,235,225,0.75)";
    c.font = "bold 92px Anton, Impact, sans-serif";
    c.textAlign = "center";
    c.textBaseline = "middle";
    c.fillText(text, 128, 70);
  });
}

export const arrowTexture = () =>
  canvasTexture("arrow", 128, 256, (c) => {
    c.clearRect(0, 0, 128, 256);
    c.fillStyle = "rgba(235,235,225,0.7)";
    c.beginPath();
    c.moveTo(64, 0);
    c.lineTo(124, 90);
    c.lineTo(84, 90);
    c.lineTo(84, 256);
    c.lineTo(44, 256);
    c.lineTo(44, 90);
    c.lineTo(4, 90);
    c.closePath();
    c.fill();
  });

export const blobShadow = () =>
  canvasTexture("blob", 128, 128, (c) => {
    const g = c.createRadialGradient(64, 64, 0, 64, 64, 64);
    g.addColorStop(0, "rgba(0,0,0,0.75)");
    g.addColorStop(0.6, "rgba(0,0,0,0.35)");
    g.addColorStop(1, "rgba(0,0,0,0)");
    c.fillStyle = g;
    c.fillRect(0, 0, 128, 128);
  });
