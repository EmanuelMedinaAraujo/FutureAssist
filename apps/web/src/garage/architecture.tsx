import { useFrame } from "@react-three/fiber";
import { useEffect, useLayoutEffect, useMemo, useRef } from "react";
import * as THREE from "three";
import { ParkedCar } from "./Car";

type Box = {
  p: [number, number, number];
  s: [number, number, number];
  color: string;
  tilt?: number;
};

function staticBoxes() {
  const boxes: Box[] = [];
  function add(p: Box["p"], s: Box["s"], color: string, tilt = 0) {
    boxes.push({ p, s, color, tilt });
  }
  add([0, 1.8, -18.4], [46, 3.6, 0.38], "#667679");
  add([-22.65, 1.8, 4], [0.4, 3.6, 45], "#526367");
  for (const z of [-17, -6, 6, 18]) {
    for (const x of [-14, 11]) {
      add([x, 1.8, z], [0.85, 3.6, 1], "#7b8986");
      add([x, 0.35, z], [1, 0.7, 1.13], "#394a50");
      add([x, 1.11, z], [0.87, 0.15, 1.02], "#9cbfb6");
      add([x, 3.52, z], [1.32, 0.22, 1.42], "#52636a");
    }
  }
  for (const x of [-18, -9, 0, 9, 18])
    add([x, 3.52, -18.1], [8.9, 0.18, 0.45], "#394a50");
  // Exposed services terminate at the open edges of the cutaway ceiling.
  for (const x of [-13.9, 11]) {
    add([x, 3.7, 0.5], [0.48, 0.24, 37], "#475657");
    add([x + 0.42, 3.93, 0.5], [0.09, 0.09, 37], "#819090");
    for (const z of [-12, 0, 12]) {
      add([x, 3.45, z], [0.35, 0.15, 2.6], "#263c43");
      add([x, 3.35, z], [0.21, 0.08, 2.45], z === 12 ? "#405054" : "#c8f4e3");
    }
  }
  for (const x of [-11.1, -8.3]) {
    for (const z of [-12.1, -14.3, -16.5]) {
      const base = (-z - 11.6) * 0.5;
      add([x, base + 0.47, z], [0.065, 0.94, 0.065], "#b9c9c4");
    }
    add([x, 2.25, -14.5], [0.08, 0.08, 5.45], "#c3d6ce", 0.46);
  }
  for (const x of [13, 19]) {
    add([x, 1.175, -11.5], [0.09, 0.025, 12.9], "#b8c2b9", 0.16);
  }
  for (const z of [-16, -13, -10, -7]) {
    add([16, 1.17 - (z + 11.5) * 0.16, z], [0.1, 0.035, 1.25], "#a4afa8", 0.16);
  }
  // Slim fixtures hang to the aisle side of each service run.
  for (const x of [-13.9, 11])
    for (const z of [-12, 0, 12]) {
      add([x + 0.42, 3.55, z], [0.85, 0.075, 0.22], "#849496");
      add([x + 0.78, 3.48, z], [0.34, 0.16, 2.4], "#53656a");
      if (z !== 12) add([x + 0.8, 3.47, z], [0.38, 0.085, 2.2], "#e0f5dd");
    }
  // Elevator surround, split steel doors and illuminated reveals.
  add([1.8, 1.72, -17.85], [4.1, 3.45, 0.8], "#304749");
  add([1.8, 1.48, -17.38], [2.12, 2.96, 0.18], "#263538");
  for (const dx of [-0.49, 0.49])
    add([1.8 + dx, 1.41, -17.25], [0.95, 2.8, 0.15], "#a1b3ac");
  for (const dx of [-1.12, 1.12])
    add([1.8 + dx, 1.47, -17.18], [0.065, 2.9, 0.07], "#d9ffe9");
  add([1.8, 2.95, -17.18], [2.3, 0.07, 0.08], "#d9ffe9");
  add([3.36, 1.3, -17.38], [0.22, 0.45, 0.12], "#a8cfbe");
  for (let i = 0; i < 12; i++) {
    const h = (i + 1) * 0.22;
    add([-9.7, h / 2, -11.9 - i * 0.44], [3.15, h, 0.45], "#758381");
    add([-9.7, h, -11.72 - i * 0.44], [3.15, 0.02, 0.055], "#b9ccc0");
  }
  add([16, 1.03, -11.5], [6.8, 0.24, 13], "#5c6969", 0.16);
  for (const x of [12.4, 19.6])
    add([x, 1.32, -11.5], [0.24, 0.65, 13], "#919e97", 0.16);
  return boxes;
}

function Boxes() {
  const ref = useRef<THREE.InstancedMesh>(null);
  const boxes = useMemo(staticBoxes, []);
  useLayoutEffect(() => {
    if (!ref.current) return;
    const dummy = new THREE.Object3D();
    for (const [i, box] of boxes.entries()) {
      dummy.position.fromArray(box.p);
      dummy.scale.fromArray(box.s);
      dummy.rotation.x = box.tilt ?? 0;
      dummy.updateMatrix();
      ref.current.setMatrixAt(i, dummy.matrix);
      ref.current.setColorAt(i, new THREE.Color(box.color));
    }
    ref.current.instanceMatrix.needsUpdate = true;
    if (ref.current.instanceColor) ref.current.instanceColor.needsUpdate = true;
  }, [boxes]);
  return (
    <instancedMesh ref={ref} args={[undefined, undefined, boxes.length]}>
      <boxGeometry />
      <meshLambertMaterial />
    </instancedMesh>
  );
}

function texture(canvas: HTMLCanvasElement) {
  const map = new THREE.CanvasTexture(canvas);
  map.colorSpace = THREE.SRGBColorSpace;
  map.anisotropy = 4;
  return map;
}

function groundMap() {
  const canvas = document.createElement("canvas");
  const unit = 32;
  canvas.width = 46 * unit;
  canvas.height = 47 * unit;
  const c = canvas.getContext("2d");
  if (!c) throw new Error("Canvas texture unavailable");
  c.scale(unit, unit);
  c.translate(23, 19);
  c.fillStyle = "#343e44";
  c.fillRect(-23, -19, 46, 47);
  for (const x of [-14, 1.8, 11])
    for (const z of [-16, -5, 6, 18]) {
      const light = c.createRadialGradient(x, z, 0.1, x, z, 7.5);
      light.addColorStop(0, z === -16 && x === 1.8 ? "#efebbd9c" : "#d4e4cb42");
      light.addColorStop(1, "#b3d2c100");
      c.fillStyle = light;
      c.fillRect(x - 7.5, z - 7.5, 15, 15);
    }
  c.lineWidth = 0.035;
  c.strokeStyle = "#252f30";
  for (let x = -23; x < 23; x += 5.75) {
    c.beginPath();
    c.moveTo(x, -19);
    c.lineTo(x, 28);
    c.stroke();
  }
  for (let z = -19; z < 28; z += 5.8) {
    c.beginPath();
    c.moveTo(-23, z);
    c.lineTo(23, z);
    c.stroke();
  }
  c.lineWidth = 0.095;
  c.font = "600 .62px monospace";
  c.textAlign = "center";
  for (const side of [-1, 1])
    for (let i = 0; i < 12; i++) {
      const x = side === -1 ? -21 : 12;
      const z = -15 + i * 3.5;
      c.strokeStyle = "#91a099";
      c.strokeRect(x, z, 7.8, 3.5);
      c.fillStyle = "#a3b0a7";
      c.fillText(String(i + 1).padStart(2, "0"), x + 3.9, z + 2);
    }
  // Paint the lobby threshold and the pedestrian path into the floor atlas.
  c.fillStyle = "#a5c3b154";
  c.fillRect(-0.14, -17.35, 3.9, 1.28);
  for (let i = 0; i < 8; i++) c.fillRect(0.54, -13 + i * 0.33, 2.5, 0.15);
  c.fillStyle = "#b7c8bbad";
  c.font = "600 1.05px monospace";
  c.fillText("B2", -5.3, -0.9);
  // Central short-stay bays beside the walking aisle.
  for (const x of [-10.2, -6.9, -3.6]) {
    c.strokeStyle = "#acbab0";
    c.strokeRect(x + 1.35, 2.2, 3.3, 5.85);
  }
  c.save();
  c.translate(1.8, 1);
  c.strokeStyle = "#92c8b49c";
  c.lineWidth = 0.1;
  c.setLineDash([0.38, 0.32]);
  c.beginPath();
  c.moveTo(0, 4.4);
  c.lineTo(0, -17.4);
  c.stroke();
  c.restore();
  for (const z of [-9, 12, 21]) {
    c.fillStyle = "#9caea273";
    c.save();
    c.translate(6, z);
    c.beginPath();
    for (const [x, y] of [
      [0, -0.8],
      [0.65, 0.05],
      [0.2, 0.05],
      [0.2, 0.85],
      [-0.2, 0.85],
      [-0.2, 0.05],
      [-0.65, 0.05],
    ] as const)
      c.lineTo(x, y);
    c.fill();
    c.restore();
  }
  // Contact shadows stay baked into the floor.
  for (const x of [-14, 11])
    for (const z of [-17, -6, 6, 18]) {
      const shade = c.createRadialGradient(x, z, 0.4, x, z, 1.65);
      shade.addColorStop(0, "#111c21a8");
      shade.addColorStop(1, "#111c2100");
      c.fillStyle = shade;
      c.fillRect(x - 2, z - 2, 4, 4);
    }
  return texture(canvas);
}

function Sign({
  text,
  position,
  width,
  color = "#c5e1d3",
  bg = "#33494a",
}: {
  text: string;
  position: [number, number, number];
  width: number;
  color?: string;
  bg?: string;
}) {
  const map = useMemo(() => {
    const canvas = document.createElement("canvas");
    canvas.width = 768;
    canvas.height = 128;
    const c = canvas.getContext("2d");
    if (!c) throw new Error("Canvas texture unavailable");
    c.fillStyle = bg;
    c.fillRect(0, 0, 768, 128);
    c.font = "600 78px sans-serif";
    c.textAlign = "center";
    c.textBaseline = "middle";
    c.fillStyle = color;
    c.fillText(text, 384, 69, 730);
    return texture(canvas);
  }, [text, color, bg]);
  useEffect(() => () => map.dispose(), [map]);
  return (
    <mesh position={position}>
      <planeGeometry args={[width, width / 6]} />
      <meshBasicMaterial map={map} />
    </mesh>
  );
}

export function Architecture() {
  const floor = useMemo(groundMap, []);
  const light = useRef<THREE.Mesh>(null);
  useEffect(() => () => floor.dispose(), [floor]);
  useFrame(({ clock }) => {
    if (light.current)
      light.current.visible =
        clock.elapsedTime % 8 > 0.16 && clock.elapsedTime % 8 < 7.92;
  });
  return (
    <>
      <mesh rotation-x={-Math.PI / 2} position={[0, -0.015, 4.5]}>
        <planeGeometry args={[46, 47]} />
        <meshLambertMaterial map={floor} />
      </mesh>
      <Boxes />
      <ParkedCar x={-17.2} z={-6.25} paint="#596b76" />
      <ParkedCar x={-17.2} z={7.75} paint="#697570" />
      <ParkedCar x={16} z={8} paint="#596978" />
      <mesh position={[1.8, 2.98, -17.1]}>
        <boxGeometry args={[2.38, 0.075, 0.09]} />
        <meshBasicMaterial color="#ffefc6" toneMapped={false} />
      </mesh>
      <mesh ref={light} position={[-13.1, 3.47, 12]}>
        <boxGeometry args={[0.38, 0.085, 2.23]} />
        <meshBasicMaterial color="#c9ede2" />
      </mesh>
      <Sign text="↑   ELEVATOR" position={[1.8, 3.23, -17.35]} width={3.2} />
      <Sign
        text="B2   /   PARKING"
        position={[-5.3, 2.2, -18.17]}
        width={5.8}
      />
      <Sign text="↗   EXIT STAIRS" position={[-10, 3, -18.15]} width={3.9} />
      <Sign text="RAMP   ↗" position={[15.7, 2.9, -18.15]} width={4.5} />
    </>
  );
}
