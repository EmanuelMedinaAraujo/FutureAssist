import { Canvas, useFrame } from "@react-three/fiber";
import { useLayoutEffect, useRef, useState } from "react";
import * as THREE from "three";
import { initialQuality, QualityGovernor } from "../game/GameScene";
import { CarBody, type CarRig } from "../game/Models";
import type { DriveDisplay } from "./DriveDisplay";
import { type Drive, grid, stationPosition } from "./drive";

type Box = {
  position: [number, number, number];
  scale: [number, number, number];
  color: string;
};

const buildings: Box[] = [];
const windows: Box[] = [];
const markings: Box[] = [];
const poles: Box[] = [];
const lamps: Box[] = [];
const lightPositions: [number, number, number][] = [];
const asphalt: Box[] = [];
const sidewalks: Box[] = [];
const parked: [number, number, number][] = [];

for (const [i, x] of grid.entries()) {
  asphalt.push({
    position: [x, 0, 48],
    scale: [13, 0.02, 530],
    color: "#292f38",
  });
  asphalt.push({
    position: [48, 0, x],
    scale: [530, 0.02, 13],
    color: "#272d36",
  });
  for (const [j, z] of grid.entries()) {
    if (i === grid.length - 1 || j === grid.length - 1 || x < -96 || z > 96)
      continue;
    sidewalks.push({
      position: [x + 24, 0, z + 24],
      scale: [35, 0.24, 35],
      color: "#414858",
    });
    for (let k = 10; k < 40; k += 7) {
      markings.push({
        position: [x, 0.028, z + k],
        scale: [0.12, 0.025, 2.6],
        color: "#9da8b0",
      });
      markings.push({
        position: [x + k, 0.028, z],
        scale: [2.6, 0.025, 0.12],
        color: "#9da8b0",
      });
    }
    for (const [lx, lz] of [
      [x + 7, z + 13],
      [x + 32, z + 7],
    ] as const) {
      poles.push({
        position: [lx, 3.2, lz],
        scale: [0.16, 6.4, 0.16],
        color: "#68758a",
      });
      lamps.push({
        position: [lx - 0.65, 6.35, lz],
        scale: [1.5, 0.18, 0.5],
        color: "#ffcb81",
      });
      lightPositions.push([lx - 0.65, 5.8, lz]);
    }
    if (x === 144 && z === -48) continue;
    const h = 9 + ((i * 11 + j * 7) % 18);
    const color =
      ["#303d50", "#3b4050", "#464551", "#283647"][(i + j) % 4] ?? "#303d50";
    buildings.push({
      position: [x + 24, h / 2, z + 24],
      scale: [28, h, 28],
      color,
    });
    for (let y = 2.6; y < h - 1; y += 4) {
      for (let k = 13; k <= 35; k += 5) {
        const lit = (i * 3 + j * 7 + k + Math.round(y)) % 5 < 2;
        const tint = lit ? "#93785a" : "#223045";
        windows.push(
          {
            position: [x + k, y, z + 9.97],
            scale: [1.5, 1.65, 0.06],
            color: tint,
          },
          {
            position: [x + k, y, z + 38.03],
            scale: [1.5, 1.65, 0.06],
            color: tint,
          },
          {
            position: [x + 9.97, y, z + k],
            scale: [0.06, 1.65, 1.5],
            color: tint,
          },
          {
            position: [x + 38.03, y, z + k],
            scale: [0.06, 1.65, 1.5],
            color: tint,
          },
        );
      }
    }
    if (x >= 0 && x <= 96 && z >= -96 && z <= 0 && (i + j) % 2 === 0)
      parked.push([x + 5.55, 0, z + 29]);
  }
}

function Boxes({
  boxes,
  emissive = false,
}: {
  boxes: Box[];
  emissive?: boolean;
}) {
  const mesh = useRef<THREE.InstancedMesh>(null);
  useLayoutEffect(() => {
    const object = new THREE.Object3D();
    const color = new THREE.Color();
    if (!mesh.current) return;
    for (const [i, box] of boxes.entries()) {
      object.position.set(...box.position);
      object.scale.set(...box.scale);
      object.updateMatrix();
      mesh.current.setMatrixAt(i, object.matrix);
      mesh.current.setColorAt(i, color.set(box.color));
    }
    mesh.current.instanceMatrix.needsUpdate = true;
    if (mesh.current.instanceColor)
      mesh.current.instanceColor.needsUpdate = true;
    mesh.current.computeBoundingSphere();
  }, [boxes]);
  return (
    <instancedMesh ref={mesh} args={[undefined, undefined, boxes.length]}>
      <boxGeometry />
      {emissive ? (
        <meshBasicMaterial />
      ) : (
        <meshStandardMaterial roughness={0.88} />
      )}
    </instancedMesh>
  );
}

function Station() {
  const [x, z] = stationPosition;
  return (
    <group position={[x, 0, z]}>
      <mesh position={[-10, 2.2, -4]}>
        <boxGeometry args={[9, 4.4, 14]} />
        <meshStandardMaterial color="#a6b0bb" />
      </mesh>
      <mesh position={[-5.46, 2.1, -3]}>
        <boxGeometry args={[0.08, 2.4, 8]} />
        <meshBasicMaterial color="#ffdcaa" />
      </mesh>
      <mesh position={[0, 4.5, 0]}>
        <boxGeometry args={[11, 0.55, 16]} />
        <meshStandardMaterial
          color="#58a7b3"
          emissive="#327c89"
          emissiveIntensity={0.7}
        />
      </mesh>
      {[-5, 5].map((offset) => (
        <mesh key={offset} position={[0, 2.1, offset]}>
          <boxGeometry args={[0.5, 4.2, 0.5]} />
          <meshStandardMaterial color="#c6d6d6" />
        </mesh>
      ))}
      <pointLight
        position={[0, 4, 0]}
        color="#dcf6ff"
        intensity={140}
        distance={20}
      />
    </group>
  );
}

function MovingScene({
  drive,
  display,
  step,
  low,
}: {
  drive: Drive;
  display: DriveDisplay;
  step: (dt: number) => void;
  low: boolean;
}) {
  const player = useRef<THREE.Group>(null);
  const follower = useRef<THREE.Group>(null);
  const street = useRef<THREE.PointLight>(null);
  const beams = useRef<THREE.PointLight>(null);
  const [rear] = useState(() => new THREE.PerspectiveCamera(27, 2.4, 0.1, 150));
  const [cameraPosition] = useState(() => new THREE.Vector3());

  function mountRig(rig: CarRig, driver: boolean) {
    for (const lamp of rig.headLamps) lamp.emissiveIntensity = 3;
    for (const lamp of rig.tailLamps) lamp.emissiveIntensity = 2;
    if (driver && rig.screen) {
      rig.screen.map = display.texture;
      rig.screen.emissiveMap = display.texture;
      rig.screen.emissive.set("#ffffff");
      rig.screen.emissiveIntensity = 0.7;
      rig.screen.needsUpdate = true;
    }
  }

  useFrame(({ gl, scene, camera, size }, dt) => {
    step(Math.min(dt, 0.25));
    const a = drive.player;
    const b = drive.follower;
    player.current?.position.set(a.x, 0, a.z);
    follower.current?.position.set(b.x, 0, b.z);
    if (player.current) player.current.rotation.y = a.heading;
    if (follower.current) follower.current.rotation.y = b.heading;
    const dx = Math.sin(a.heading);
    const dz = Math.cos(a.heading);
    cameraPosition.set(a.x - dx * 10 + dz * 1.6, 4.7, a.z - dz * 10 - dx * 1.6);
    camera.position.lerp(cameraPosition, 1 - Math.exp(-dt * 6));
    camera.lookAt(a.x + dx * 13, 1.5, a.z + dz * 13);
    if (street.current) {
      let closest = Infinity;
      for (const light of lightPositions) {
        const gap = (light[0] - a.x) ** 2 + (light[2] - a.z) ** 2;
        if (gap >= closest) continue;
        closest = gap;
        street.current.position.set(...light);
      }
    }
    beams.current?.position.set(a.x + dx * 8, 1.6, a.z + dz * 8);
    gl.render(scene, camera);

    const w = Math.min(290, size.width * 0.35);
    const h = w / 2.4;
    rear.aspect = w / h;
    rear.updateProjectionMatrix();
    rear.position.set(a.x - dx * 2.75, 1.1, a.z - dz * 2.75);
    rear.lookAt(a.x - dx * 23, 1.1, a.z - dz * 23);
    gl.setViewport(size.width - w - 20, size.height - h - 50, w, h);
    gl.setScissor(size.width - w - 20, size.height - h - 50, w, h);
    gl.setScissorTest(true);
    gl.render(scene, rear);
    gl.setScissorTest(false);
    gl.setViewport(0, 0, size.width, size.height);
  }, 1);

  return (
    <>
      <group ref={player}>
        <CarBody detailed paint="#d8e6e9" rig={(rig) => mountRig(rig, true)} />
      </group>
      <group ref={follower}>
        <CarBody paint="#8c9196" rig={(rig) => mountRig(rig, false)} />
      </group>
      <pointLight ref={beams} color="#c0ddff" intensity={80} distance={23} />
      <pointLight
        ref={street}
        color="#ffbe79"
        intensity={low ? 95 : 200}
        distance={low ? 19 : 30}
      />
    </>
  );
}

export function CityScene({
  drive,
  display,
  step,
}: {
  drive: Drive;
  display: DriveDisplay;
  step: (dt: number) => void;
}) {
  const [quality, setQuality] = useState(initialQuality);
  return (
    <Canvas
      camera={{ fov: 56, near: 0.1, far: 180, position: [-3, 5, 51] }}
      dpr={quality === "low" ? 0.8 : [1, 1.5]}
      gl={{
        antialias: quality === "high",
        powerPreference: "high-performance",
      }}
    >
      <QualityGovernor quality={quality} setQuality={setQuality} />
      <color attach="background" args={["#0c182b"]} />
      <fog attach="fog" args={["#0c182b", 32, 155]} />
      <hemisphereLight args={["#a9c5ef", "#343445", 1.42]} />
      <directionalLight
        position={[5, 10, 8]}
        color="#b4d2ff"
        intensity={0.85}
      />
      <Boxes boxes={asphalt} />
      <Boxes boxes={sidewalks} />
      <Boxes boxes={buildings} />
      <Boxes boxes={windows} emissive />
      <Boxes boxes={markings} />
      <Boxes boxes={poles} />
      <Boxes boxes={lamps} emissive />
      <Station />
      {parked.map((position, i) => (
        <group key={position.join(",")} position={position}>
          <CarBody paint={i % 2 === 0 ? "#364454" : "#694a4a"} />
        </group>
      ))}
      <MovingScene
        drive={drive}
        display={display}
        step={step}
        low={quality === "low"}
      />
    </Canvas>
  );
}
