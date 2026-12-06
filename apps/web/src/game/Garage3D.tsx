import { MeshReflectorMaterial } from "@react-three/drei";
import { useFrame } from "@react-three/fiber";
import { useMemo, useRef } from "react";
import * as THREE from "three";
import {
  BAY_DEPTH,
  BAY_WIDTH,
  bays,
  elevatorDoor,
  GARAGE,
  LIFT_SHAFT,
  pillars,
} from "./layout";
import {
  arrowTexture,
  ceilingTexture,
  concreteFloor,
  concreteWall,
  floorRoughness,
  floorText,
  pillarTexture,
  signTexture,
} from "./textures";

const H = GARAGE.ceiling;
const width = GARAGE.maxX - GARAGE.minX;
const depth = GARAGE.maxZ - GARAGE.minZ;
const cx = (GARAGE.maxX + GARAGE.minX) / 2;
const cz = (GARAGE.maxZ + GARAGE.minZ) / 2;

/** Fixture rows along the aisle; some tubes are dead, one flickers. */
export const fixtures = Array.from({ length: 10 }, (_, i) => ({
  z: -16.5 + i * 5.2,
  state: [1, 2, 6].includes(i) ? "dead" : i === 4 ? "flicker" : "on",
}));

function Floor({ reflect }: { reflect: boolean }) {
  const map = concreteFloor();
  const roughness = floorRoughness();
  return (
    <mesh rotation-x={-Math.PI / 2} position={[cx, 0, cz + 6]} receiveShadow>
      <planeGeometry args={[width, depth + 12]} />
      {reflect ? (
        <MeshReflectorMaterial
          map={map}
          roughnessMap={roughness}
          color="#8a8d8f"
          roughness={0.82}
          metalness={0.25}
          blur={[260, 80]}
          resolution={512}
          mixBlur={1}
          mixStrength={3.2}
          mixContrast={1.05}
          depthScale={0.6}
          minDepthThreshold={0.4}
          maxDepthThreshold={1.3}
          mirror={0}
        />
      ) : (
        <meshStandardMaterial
          map={map}
          roughnessMap={roughness}
          color="#8a8d8f"
          roughness={0.7}
          metalness={0.2}
        />
      )}
    </mesh>
  );
}

function Markings() {
  const lines = useMemo(() => {
    const out: { x: number; z: number; w: number; d: number }[] = [];
    for (const side of [-1, 1]) {
      const x = side * (GARAGE.aisleHalf + BAY_DEPTH / 2 + 0.2);
      for (let i = 0; i <= 13; i++) {
        out.push({
          x,
          z: -11.4 - BAY_WIDTH / 2 + i * BAY_WIDTH,
          w: BAY_DEPTH,
          d: 0.1,
        });
      }
    }
    // Dashed centre line of the aisle.
    for (let z = -12; z < 29; z += 3) out.push({ x: 0, z, w: 0.12, d: 1.5 });
    return out;
  }, []);
  const arrow = arrowTexture();
  return (
    <group position-y={0.004}>
      {lines.map((l) => (
        <mesh
          key={`${l.x}:${l.z}`}
          rotation-x={-Math.PI / 2}
          position={[l.x, 0, l.z]}
        >
          <planeGeometry args={[l.w, l.d]} />
          <meshStandardMaterial
            color="#d9d8cf"
            roughness={0.6}
            transparent
            opacity={0.8}
          />
        </mesh>
      ))}
      {bays.map((bay) => (
        <mesh
          key={bay.id}
          rotation={[-Math.PI / 2, 0, -bay.heading]}
          position={[bay.x - bay.side * 1.9, 0.002, bay.z]}
        >
          <planeGeometry args={[1.1, 0.55]} />
          <meshStandardMaterial
            map={floorText(bay.id)}
            transparent
            roughness={0.7}
          />
        </mesh>
      ))}
      {[-1.7, 1.7].flatMap((x) =>
        [22, 8, -6].map((z) => (
          <mesh
            key={`${x}${z}`}
            rotation={[-Math.PI / 2, 0, x < 0 ? Math.PI : 0]}
            position={[x, 0.002, z]}
          >
            <planeGeometry args={[0.7, 1.6]} />
            <meshStandardMaterial map={arrow} transparent roughness={0.7} />
          </mesh>
        )),
      )}
      {/* Walkway to the lifts. */}
      {[-2.2, -1.32, -0.44, 0.44, 1.32, 2.2].map((x) => (
        <mesh key={x} rotation-x={-Math.PI / 2} position={[x, 0.003, -15]}>
          <planeGeometry args={[0.5, 2.6]} />
          <meshStandardMaterial
            color="#e7e5d8"
            roughness={0.6}
            transparent
            opacity={0.85}
          />
        </mesh>
      ))}
    </group>
  );
}

/** An alpha mask that cuts the lift opening out of a north-wall plane. */
function liftOpeningMask(planeHeight: number) {
  const canvas = document.createElement("canvas");
  canvas.width = 2048;
  canvas.height = 256;
  const c = canvas.getContext("2d");
  if (c) {
    c.fillStyle = "#ffffff";
    c.fillRect(0, 0, canvas.width, canvas.height);
    const left = cx - width / 2;
    const x0 = ((elevatorDoor.x - LIFT_SHAFT.half - left) / width) * 2048;
    const x1 = ((elevatorDoor.x + LIFT_SHAFT.half - left) / width) * 2048;
    const top = Math.max(0, 1 - LIFT_SHAFT.height / planeHeight) * 256;
    c.fillStyle = "#000000";
    c.fillRect(x0, top, x1 - x0, 256 - top);
  }
  return new THREE.CanvasTexture(canvas);
}

function Walls() {
  const wall = concreteWall();
  const wallMask = useMemo(() => liftOpeningMask(H + 0.3), []);
  const bandMask = useMemo(() => liftOpeningMask(1.1), []);
  const ceiling = ceilingTexture();
  const sideTex = useMemo(() => {
    const t = wall.clone();
    t.repeat.set(depth / 6, 1);
    t.needsUpdate = true;
    return t;
  }, [wall]);
  const endTex = useMemo(() => {
    const t = wall.clone();
    t.repeat.set(width / 6, 1);
    t.needsUpdate = true;
    return t;
  }, [wall]);
  return (
    <group>
      {/* Ceiling slab with downstand beams. */}
      <mesh rotation-x={Math.PI / 2} position={[cx, H + 0.3, cz + 6]}>
        <planeGeometry args={[width, depth + 12]} />
        <meshStandardMaterial map={ceiling} color="#6f7372" roughness={0.95} />
      </mesh>
      {Array.from({ length: 11 }, (_, i) => -18 + i * 5.2).map((z) => (
        <mesh key={z} position={[cx, H + 0.1, z]}>
          <boxGeometry args={[width, 0.42, 0.45]} />
          <meshStandardMaterial
            map={ceiling}
            color="#7b7f7d"
            roughness={0.95}
          />
        </mesh>
      ))}
      {/* Service pipes along the aisle. */}
      {[
        [-2.8, "#8a2c24", 0.11],
        [-2.5, "#9ea3a3", 0.07],
        [2.9, "#5d6a6c", 0.15],
      ].map(([x, color, r]) => (
        <mesh
          key={String(x)}
          rotation-x={Math.PI / 2}
          position={[Number(x), H - 0.12, cz + 4]}
        >
          <cylinderGeometry args={[Number(r), Number(r), depth + 8, 10]} />
          <meshStandardMaterial
            color={String(color)}
            roughness={0.55}
            metalness={0.4}
          />
        </mesh>
      ))}
      {/* Side walls with a painted lower band. */}
      {[GARAGE.minX, GARAGE.maxX].map((x) => (
        <group key={x}>
          <mesh
            position={[x, H / 2 + 0.15, cz + 6]}
            rotation-y={x < 0 ? Math.PI / 2 : -Math.PI / 2}
          >
            <planeGeometry args={[depth + 12, H + 0.3]} />
            <meshStandardMaterial
              map={sideTex}
              color="#9da19e"
              roughness={0.9}
            />
          </mesh>
          <mesh
            position={[x + (x < 0 ? 0.01 : -0.01), 0.55, cz + 6]}
            rotation-y={x < 0 ? Math.PI / 2 : -Math.PI / 2}
          >
            <planeGeometry args={[depth + 12, 1.1]} />
            <meshStandardMaterial color="#2a3036" roughness={0.7} />
          </mesh>
          <mesh
            position={[x + (x < 0 ? 0.012 : -0.012), 1.12, cz + 6]}
            rotation-y={x < 0 ? Math.PI / 2 : -Math.PI / 2}
          >
            <planeGeometry args={[depth + 12, 0.06]} />
            <meshStandardMaterial color="#e8c13a" roughness={0.6} />
          </mesh>
        </group>
      ))}
      {/* North wall with the lift opening. */}
      <mesh position={[cx, H / 2 + 0.15, GARAGE.minZ]}>
        <planeGeometry args={[width, H + 0.3]} />
        <meshStandardMaterial
          map={endTex}
          alphaMap={wallMask}
          alphaTest={0.5}
          color="#9da19e"
          roughness={0.9}
        />
      </mesh>
      <mesh position={[cx, 0.55, GARAGE.minZ + 0.01]}>
        <planeGeometry args={[width, 1.1]} />
        <meshStandardMaterial
          alphaMap={bandMask}
          alphaTest={0.5}
          color="#2a3036"
          roughness={0.7}
        />
      </mesh>
      {/* Entrance tunnel walls to the south (car comes in here). */}
      {[-3.8, 4.2].map((x) => (
        <mesh key={x} position={[x, H / 2, GARAGE.maxZ + 7]}>
          <boxGeometry args={[0.4, H, 14]} />
          <meshStandardMaterial map={sideTex} color="#8b8f8c" roughness={0.9} />
        </mesh>
      ))}
      {/* South wall either side of the tunnel. */}
      {[
        { x: (GARAGE.minX - 3.8) / 2, w: -3.8 - GARAGE.minX },
        { x: (GARAGE.maxX + 4.2) / 2, w: GARAGE.maxX - 4.2 },
      ].map(({ x, w }) => (
        <mesh
          key={x}
          position={[x, H / 2 + 0.15, GARAGE.maxZ]}
          rotation-y={Math.PI}
        >
          <planeGeometry args={[w, H + 0.3]} />
          <meshStandardMaterial map={endTex} color="#9da19e" roughness={0.9} />
        </mesh>
      ))}
      <mesh position={[0.2, H / 2, GARAGE.maxZ + 14]} rotation-y={Math.PI}>
        <planeGeometry args={[8.4, H]} />
        <meshStandardMaterial color="#0b0d0f" />
      </mesh>
    </group>
  );
}

function Pillars() {
  const tex = pillarTexture("B2");
  return (
    <group>
      {pillars.map((p) => (
        <mesh
          key={`${p.x}:${p.z}`}
          position={[p.x, H / 2 + 0.15, p.z]}
          castShadow
        >
          <boxGeometry args={[0.7, H + 0.3, 0.7]} />
          <meshStandardMaterial map={tex} roughness={0.85} />
        </mesh>
      ))}
    </group>
  );
}

function Fixtures() {
  const flicker = useRef<THREE.PointLight>(null);
  const flickerTube = useRef<THREE.MeshBasicMaterial>(null);
  useFrame(({ clock }) => {
    const t = clock.elapsedTime;
    // Irregular stutter like a failing starter.
    const on =
      Math.sin(t * 13.1) + Math.sin(t * 7.3 + 1.2) + Math.sin(t * 2.1) > 0.4 ||
      t % 4 < 2.4;
    if (flicker.current) flicker.current.intensity = on ? 9 : 0.2;
    flickerTube.current?.color.set(on ? "#e9fff6" : "#2a3030");
  });
  return (
    <group>
      {fixtures.map((f) =>
        [-1.6, 1.6].map((x) => (
          <group key={`${f.z}:${x}`} position={[x, H - 0.05, f.z]}>
            <mesh>
              <boxGeometry args={[0.22, 0.08, 1.5]} />
              <meshStandardMaterial
                color="#6b7171"
                metalness={0.5}
                roughness={0.4}
              />
            </mesh>
            <mesh position-y={-0.05}>
              <boxGeometry args={[0.12, 0.04, 1.4]} />
              <meshBasicMaterial
                ref={f.state === "flicker" && x < 0 ? flickerTube : undefined}
                color={f.state === "dead" ? "#2a3030" : "#e9fff6"}
                toneMapped={false}
              />
            </mesh>
          </group>
        )),
      )}
      {fixtures.map((f) =>
        f.state === "dead" ? null : (
          <pointLight
            key={f.z}
            ref={f.state === "flicker" ? flicker : undefined}
            position={[0, H - 0.35, f.z]}
            color="#d9f3ec"
            intensity={9}
            distance={13}
            decay={1.6}
          />
        ),
      )}
    </group>
  );
}

/** The lit cabin behind the lift doors. */
/**
 * The cabin glows by itself instead of carrying a light: one more light
 * would make every material's shader heavier for a room seen only at the end.
 */
function LiftCabin() {
  const { half, depth: d, height } = LIFT_SHAFT.cabin;
  const back = GARAGE.minZ - d;
  const mid = GARAGE.minZ - d / 2;
  const steel = (
    <meshStandardMaterial
      color="#a9b0b4"
      metalness={0.55}
      roughness={0.32}
      emissive="#6f6a60"
      emissiveIntensity={0.55}
    />
  );
  return (
    <group position={[elevatorDoor.x, 0, 0]}>
      <mesh position={[0, 0.005, mid]} rotation-x={-Math.PI / 2}>
        <planeGeometry args={[half * 2, d]} />
        <meshStandardMaterial
          color="#2b2f33"
          roughness={0.8}
          emissive="#3a3630"
          emissiveIntensity={0.6}
        />
      </mesh>
      <mesh position={[0, height, mid]} rotation-x={Math.PI / 2}>
        <planeGeometry args={[half * 2, d]} />
        <meshStandardMaterial
          color="#d9dcd8"
          roughness={0.6}
          emissive="#d9d2c2"
          emissiveIntensity={0.5}
        />
      </mesh>
      <mesh position={[0, height - 0.01, mid]} rotation-x={Math.PI / 2}>
        <planeGeometry args={[half * 1.2, d * 0.6]} />
        <meshBasicMaterial color="#fff4dc" toneMapped={false} />
      </mesh>
      <mesh position={[0, height / 2, back]}>
        <planeGeometry args={[half * 2, height]} />
        {steel}
      </mesh>
      {[-1, 1].map((side) => (
        <mesh
          key={side}
          position={[side * half, height / 2, mid]}
          rotation-y={(-side * Math.PI) / 2}
        >
          <planeGeometry args={[d, height]} />
          {steel}
        </mesh>
      ))}
      <mesh position={[0, 0.95, back + 0.06]}>
        <boxGeometry args={[half * 1.5, 0.04, 0.04]} />
        <meshStandardMaterial color="#e3e7e9" metalness={0.9} roughness={0.2} />
      </mesh>
    </group>
  );
}

function Lobby() {
  const lift = signTexture("LIFT  ↑  AUFZUG", {
    bg: "#18222b",
    fg: "#ffb547",
    width: 640,
  });
  const exit = signTexture("EXIT  →", { bg: "#0d5c3a" });
  const level = signTexture("LEVEL B2", { bg: "#1b1d1f", fg: "#f2c230" });
  const door = elevatorDoor;
  const frameDepth = 0.32;
  const frameZ = GARAGE.minZ + frameDepth / 2;
  const front = GARAGE.minZ + frameDepth + 0.01;
  return (
    <group>
      {/* Lift frame around the opening; the doors slide into it. */}
      {[-1, 1].map((side) => (
        <mesh
          key={side}
          position={[
            door.x + (side * (LIFT_SHAFT.half + LIFT_SHAFT.frameHalf)) / 2,
            1.45,
            frameZ,
          ]}
        >
          <boxGeometry
            args={[LIFT_SHAFT.frameHalf - LIFT_SHAFT.half, 2.9, frameDepth]}
          />
          <meshStandardMaterial
            color="#3a4246"
            metalness={0.6}
            roughness={0.35}
          />
        </mesh>
      ))}
      <mesh position={[door.x, (LIFT_SHAFT.height + 2.9) / 2, frameZ]}>
        <boxGeometry
          args={[LIFT_SHAFT.half * 2, 2.9 - LIFT_SHAFT.height, frameDepth]}
        />
        <meshStandardMaterial
          color="#3a4246"
          metalness={0.6}
          roughness={0.35}
        />
      </mesh>
      <LiftCabin />
      <mesh position={[door.x, 2.32, front]}>
        <boxGeometry args={[2.3, 0.06, 0.04]} />
        <meshBasicMaterial color="#ffe3a8" toneMapped={false} />
      </mesh>
      <mesh position={[door.x + 1.45, 1.2, front]}>
        <circleGeometry args={[0.05, 16]} />
        <meshBasicMaterial color="#ffb347" toneMapped={false} />
      </mesh>
      <mesh position={[door.x, 2.68, front]}>
        <planeGeometry args={[2.4, 0.45]} />
        <meshBasicMaterial map={lift} toneMapped={false} />
      </mesh>
      <pointLight
        position={[door.x, 2.4, door.z + 1.6]}
        color="#ffd9a0"
        intensity={7}
        distance={8}
        decay={1.5}
      />
      <mesh position={[-8, 2.6, GARAGE.minZ + 0.03]}>
        <planeGeometry args={[1.1, 0.34]} />
        <meshBasicMaterial map={exit} toneMapped={false} />
      </mesh>
      <mesh position={[6.5, 2.2, GARAGE.minZ + 0.03]}>
        <planeGeometry args={[2.4, 0.75]} />
        <meshStandardMaterial map={level} roughness={0.8} />
      </mesh>
      {/* Stairwell door on the west wall. */}
      <mesh position={[GARAGE.minX + 0.02, 1.05, 14]} rotation-y={Math.PI / 2}>
        <planeGeometry args={[1.1, 2.1]} />
        <meshStandardMaterial color="#4b5a4c" roughness={0.6} metalness={0.3} />
      </mesh>
      <mesh position={[GARAGE.minX + 0.03, 2.35, 14]} rotation-y={Math.PI / 2}>
        <planeGeometry args={[1, 0.3]} />
        <meshBasicMaterial map={exit} toneMapped={false} />
      </mesh>
    </group>
  );
}

export function Garage3D({ quality }: { quality: "high" | "low" }) {
  return (
    <group>
      <Floor reflect={quality === "high"} />
      <Markings />
      <Walls />
      <Pillars />
      <Fixtures />
      <Lobby />
    </group>
  );
}
