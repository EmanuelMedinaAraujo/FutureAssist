import { useFrame } from "@react-three/fiber";
import { useEffect, useMemo, useRef } from "react";
import * as THREE from "three";
import type { GaragePlayer } from "./player";

function Hull({ sections, color }: { sections: number[][]; color: string }) {
  // Cross-sections run from nose to tail: z, bottom width, top width, bottom y, top y.
  const geometry = useMemo(() => {
    const points: number[] = [];
    const indices: number[] = [];
    for (const [i, section] of sections.entries()) {
      const [z = 0, w = 1, t = 1, b = 0, h = 1] = section;
      points.push(-w, b, z, -t, h, z, t, h, z, w, b, z);
      if (i === 0) continue;
      for (let k = 0; k < 4; k++) {
        const a = (i - 1) * 4 + k,
          n = (i - 1) * 4 + ((k + 1) % 4);
        indices.push(a, n + 4, n, a, a + 4, n + 4);
      }
    }
    const last = points.length / 3 - 4;
    indices.push(
      0,
      1,
      2,
      0,
      2,
      3,
      last,
      last + 2,
      last + 1,
      last,
      last + 3,
      last + 2,
    );
    const geo = new THREE.BufferGeometry();
    geo.setAttribute("position", new THREE.Float32BufferAttribute(points, 3));
    geo.setIndex(indices);
    const flat = geo.toNonIndexed();
    geo.dispose();
    flat.computeVertexNormals();
    return flat;
  }, [sections]);
  useEffect(() => () => geometry.dispose(), [geometry]);
  return (
    <mesh geometry={geometry}>
      <meshStandardMaterial color={color} metalness={0.15} roughness={0.42} />
    </mesh>
  );
}
const body = [
  [-2.37, 0.78, 0.83, 0.4, 0.72],
  [-2.08, 0.96, 0.96, 0.32, 0.88],
  [-0.65, 1.04, 0.98, 0.31, 1.02],
  [1.38, 1.03, 0.96, 0.33, 1.02],
  [2.15, 0.88, 0.93, 0.42, 0.88],
];
const glass = [
  [-1.08, 0.93, 0.91, 0.94, 0.98],
  [-0.44, 0.95, 0.76, 0.98, 1.53],
  [0.85, 0.94, 0.76, 0.98, 1.52],
  [1.58, 0.87, 0.82, 0.96, 1.01],
];
const roof = [
  [-0.48, 0.77, 0.71, 1.49, 1.56],
  [-0.25, 0.78, 0.72, 1.52, 1.6],
  [0.76, 0.78, 0.72, 1.51, 1.6],
  [0.94, 0.76, 0.71, 1.48, 1.54],
];
function Part({
  p,
  s,
  color,
}: {
  p: [number, number, number];
  s: [number, number, number];
  color: string;
}) {
  return (
    <mesh position={p}>
      <boxGeometry args={s} />
      <meshLambertMaterial color={color} />
    </mesh>
  );
}
export function ParkedCar({
  x,
  z,
  paint,
}: {
  x: number;
  z: number;
  paint: string;
}) {
  return (
    <group position={[x, 0, z]} rotation-y={Math.PI / 2}>
      <Part p={[0, 0.3, 0]} s={[1.75, 0.48, 3.75]} color="#253034" />
      <Hull sections={body} color={paint} />
      <Hull sections={glass} color="#283942" />
      <Hull sections={roof} color={paint} />
    </group>
  );
}
export function Car({ player }: { player: GaragePlayer }) {
  const ref = useRef<THREE.Group>(null),
    lamps = useRef<THREE.MeshBasicMaterial>(null);
  const indicator = useRef<THREE.MeshBasicMaterial>(null),
    beam = useRef<THREE.Group>(null);
  const door = useRef<THREE.Group>(null),
    mirrors = useRef<THREE.Group>(null);
  useFrame(({ clock }, dt) => {
    const s = player.signals;
    ref.current?.position.set(player.world.car.x, 0, player.world.car.z);
    const pulse = s.flashing && clock.elapsedTime % 0.48 < 0.25;
    lamps.current?.color.set(pulse || s.headlights ? "#e5fff3" : "#b2ccc9");
    indicator.current?.color.set(pulse ? "#ffbc68" : "#51645f");
    if (beam.current) beam.current.visible = pulse || s.headlights;
    if (mirrors.current) mirrors.current.scale.x = s.locked ? 0.83 : 1;
    if (door.current)
      door.current.rotation.y = THREE.MathUtils.damp(
        door.current.rotation.y,
        s.driverDoor === "open" ? -0.9 : 0,
        7,
        dt,
      );
  });
  return (
    <group ref={ref}>
      <mesh rotation-x={-Math.PI / 2} position-y={0.012} scale={[1.3, 2.52, 1]}>
        <circleGeometry args={[1, 40]} />
        <meshBasicMaterial
          color="#17282a"
          opacity={0.55}
          transparent
          depthWrite={false}
        />
      </mesh>
      <Hull sections={body} color="#83aba7" />
      <Hull sections={glass} color="#263d47" />
      <Hull sections={roof} color="#98bab1" />
      <Part p={[0, 0.45, -2.36]} s={[1.38, 0.13, 0.06]} color="#25363d" />
      <Part p={[0, 0.7, 2.15]} s={[1.61, 0.12, 0.04]} color="#514548" />
      {[-1, 1].map((side) => (
        <group key={side}>
          {[-1.42, 1.38].map((z) => (
            <group
              position={[side * 0.98, 0.43, z]}
              rotation-z={Math.PI / 2}
              key={z}
            >
              <mesh>
                <cylinderGeometry args={[0.425, 0.425, 0.24, 16]} />
                <meshLambertMaterial color="#1e282c" />
              </mesh>
              <mesh position-y={-side * 0.13}>
                <cylinderGeometry args={[0.265, 0.265, 0.025, 12]} />
                <meshLambertMaterial color="#8e9d9c" />
              </mesh>
              <mesh position-y={-side * 0.15}>
                <cylinderGeometry args={[0.14, 0.14, 0.026, 6]} />
                <meshLambertMaterial color="#394848" />
              </mesh>
            </group>
          ))}
          <Part
            p={[side * 0.89, 1.23, 0.29]}
            s={[0.065, 0.49, 0.11]}
            color="#405555"
          />
          <Part
            p={[side * 0.64, 0.77, 2.17]}
            s={[0.44, 0.1, 0.04]}
            color="#aa7d79"
          />
        </group>
      ))}
      <group ref={mirrors}>
        {[-1, 1].map((side) => (
          <Part
            key={side}
            p={[side * 1.03, 1.13, -0.58]}
            s={[0.28, 0.13, 0.25]}
            color="#759a97"
          />
        ))}
      </group>
      <group ref={door} position={[-0.99, 0.64, -0.91]}>
        <Part p={[0, 0.08, 0.56]} s={[0.07, 0.42, 1.1]} color="#88aba6" />
        <Part p={[-0.046, 0.23, 0.91]} s={[0.05, 0.05, 0.22]} color="#30484a" />
      </group>
      <mesh position={[0, 0.75, -2.38]}>
        <boxGeometry args={[1.58, 0.075, 0.05]} />
        <meshBasicMaterial ref={lamps} />
      </mesh>
      <mesh position={[0, 0.8, 2.18]}>
        <boxGeometry args={[1.74, 0.06, 0.04]} />
        <meshBasicMaterial ref={indicator} />
      </mesh>
      <group ref={beam}>
        {[-1, 1].map((s) => (
          <mesh
            key={s}
            position={[s * 0.66, 0.04, -4.18]}
            rotation-x={-Math.PI / 2}
            scale={[0.82, 2.25, 1]}
          >
            <circleGeometry args={[1, 20]} />
            <meshBasicMaterial
              color="#d5efc9"
              transparent
              opacity={0.21}
              depthWrite={false}
            />
          </mesh>
        ))}
      </group>
    </group>
  );
}
