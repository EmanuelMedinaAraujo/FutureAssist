import { MeshReflectorMaterial } from "@react-three/drei";
import { useFrame } from "@react-three/fiber";
import { useMemo, useRef } from "react";
import type * as THREE from "three";
import {
  BAY_DEPTH,
  BAY_WIDTH,
  bays,
  elevatorDoor,
  GARAGE,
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

function Walls() {
  const wall = concreteWall();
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
      {/* North wall with the lift lobby. */}
      <mesh position={[cx, H / 2 + 0.15, GARAGE.minZ]}>
        <planeGeometry args={[width, H + 0.3]} />
        <meshStandardMaterial map={endTex} color="#9da19e" roughness={0.9} />
      </mesh>
      <mesh position={[cx, 0.55, GARAGE.minZ + 0.01]}>
        <planeGeometry args={[width, 1.1]} />
        <meshStandardMaterial color="#2a3036" roughness={0.7} />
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

function Lobby() {
  const lift = signTexture("LIFT  ↑  AUFZUG", {
    bg: "#18222b",
    fg: "#ffb547",
    width: 640,
  });
  const exit = signTexture("EXIT  →", { bg: "#0d5c3a" });
  const level = signTexture("LEVEL B2", { bg: "#1b1d1f", fg: "#f2c230" });
  const door = elevatorDoor;
  return (
    <group>
      {/* Lit glass lobby box around the lift doors. */}
      <mesh position={[door.x, 1.45, door.z + 0.12]}>
        <boxGeometry args={[3.6, 2.9, 0.2]} />
        <meshStandardMaterial
          color="#3a4246"
          metalness={0.6}
          roughness={0.35}
        />
      </mesh>
      {[-0.52, 0.52].map((dx) => (
        <mesh key={dx} position={[door.x + dx, 1.12, door.z + 0.24]}>
          <boxGeometry args={[1.02, 2.2, 0.05]} />
          <meshStandardMaterial
            color="#b9c2c6"
            metalness={0.95}
            roughness={0.22}
          />
        </mesh>
      ))}
      <mesh position={[door.x, 2.3, door.z + 0.25]}>
        <boxGeometry args={[2.3, 0.06, 0.04]} />
        <meshBasicMaterial color="#ffe3a8" toneMapped={false} />
      </mesh>
      <mesh position={[door.x + 1.45, 1.2, door.z + 0.24]}>
        <circleGeometry args={[0.05, 16]} />
        <meshBasicMaterial color="#ffb347" toneMapped={false} />
      </mesh>
      <mesh position={[door.x, 2.68, door.z + 0.25]}>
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
