import { Html, OrbitControls } from "@react-three/drei";
import { Canvas, useFrame, useThree } from "@react-three/fiber";
import {
  Component,
  type ComponentRef,
  type ReactNode,
  useEffect,
  useMemo,
  useRef,
} from "react";
import * as THREE from "three";

type Controls = ComponentRef<typeof OrbitControls>;

import { Architecture } from "./architecture";
import { Car } from "./Car";
import { bearing, distance } from "./perception";
import type { GaragePlayer } from "./player";

function CameraRig({ top, player }: { top: boolean; player: GaragePlayer }) {
  const controls = useRef<Controls>(null);
  const { camera, size } = useThree();
  const transition = useRef(true);
  const destination = useMemo(() => new THREE.Vector3(), []);
  const target = useMemo(() => new THREE.Vector3(), []);
  const zoom = Math.min(
    size.width / (top ? 39 : 27),
    size.height / (top ? 50 : 23),
  );
  useEffect(() => {
    transition.current = zoom > 0;
  }, [zoom]);
  useFrame((_, dt) => {
    const orbit = controls.current;
    if (!orbit || !(camera instanceof THREE.OrthographicCamera)) return;
    if (transition.current) {
      const z = THREE.MathUtils.clamp(player.world.lena.z * 0.42, -4, 3);
      target.set(0, 0.35, top ? 4.5 : z - 2.9);
      destination.copy(target).add(top ? topOffset : orbitOffset);
      const f = 1 - Math.exp(-7 * Math.min(dt, 0.1));
      camera.position.lerp(destination, f);
      orbit.target.lerp(target, f);
      camera.zoom = THREE.MathUtils.lerp(camera.zoom, zoom, f);
      camera.updateProjectionMatrix();
      orbit.update();
      if (
        camera.position.distanceTo(destination) < 0.04 &&
        Math.abs(camera.zoom - zoom) < 0.04
      ) {
        camera.position.copy(destination);
        orbit.target.copy(target);
        camera.zoom = zoom;
        camera.updateProjectionMatrix();
        orbit.update();
        transition.current = false;
      }
    } else if (player.mode === "free" && !top) {
      // Translate camera and pivot together to preserve the driver's orbit and zoom.
      const follow = 1 - Math.exp(-3 * Math.min(dt, 0.1));
      const dx = (player.world.lena.x - orbit.target.x) * follow;
      const dz = (player.world.lena.z - orbit.target.z) * follow;
      orbit.target.x += dx;
      camera.position.x += dx;
      orbit.target.z += dz;
      camera.position.z += dz;
      orbit.update();
    }
  });
  return (
    <OrbitControls
      ref={controls}
      enablePan={false}
      enableRotate={!top}
      enableZoom={!top}
      minZoom={zoom * 0.68}
      maxZoom={zoom * 2.7}
      maxPolarAngle={Math.PI * 0.44}
      minPolarAngle={0.001}
      enableDamping
      onStart={() => {
        transition.current = false;
      }}
    />
  );
}
const topOffset = new THREE.Vector3(0, 39, 0.35),
  orbitOffset = new THREE.Vector3(15, 16, 19);

function Ranges({ player }: { player: GaragePlayer }) {
  const node = useRef<THREE.Group>(null);
  useFrame(() =>
    node.current?.position.set(player.world.lena.x, 0.035, player.world.lena.z),
  );
  return (
    <group ref={node}>
      {[5, 10, 20].map((r) => (
        <group key={r}>
          <mesh rotation-x={-Math.PI / 2}>
            <ringGeometry args={[r - 0.026, r + 0.026, 120]} />
            <meshBasicMaterial
              color="#b4d7cc"
              opacity={0.39}
              transparent
              depthWrite={false}
            />
          </mesh>
          <Html
            position={[r * 0.79, 0, -r * 0.613]}
            center
            zIndexRange={[2, 0]}
          >
            <span className="range-label">{r} m</span>
          </Html>
        </group>
      ))}
    </group>
  );
}

function Person({ id, player }: { id: string; player: GaragePlayer }) {
  const root = useRef<THREE.Group>(null),
    body = useRef<THREE.Group>(null),
    arrow = useRef<THREE.Group>(null);
  const ring = useRef<THREE.MeshBasicMaterial>(null);
  const lena = id === "Lena";
  const seated =
    lena &&
    player.mode === "scenario" &&
    player.scenario.id === "S1" &&
    player.signals.interiorOccupancy > 0;
  const detection = player.detections.find((p) => p.trackId === id);
  const person = player.world.people.find((p) => p.id === id);
  const metres =
    detection?.distance_m ??
    (person ? Math.round(distance(person, player.world.lena)) : 0);
  const color = lena
    ? "#c5adf3"
    : detection?.approaching && detection.distance < 8
      ? "#ff967f"
      : detection?.approaching && detection.distance <= 20
        ? "#eac58a"
        : "#a8ddd0";
  useFrame(() => {
    const person = lena
      ? player.world.lena
      : player.world.people.find((p) => p.id === id);
    if (!person || !root.current || !body.current) return;
    root.current.position.set(person.x, 0, person.z);
    body.current.position.y =
      person.moving && player.playing
        ? 0.055 * Math.abs(Math.sin(player.time * 5.7))
        : 0;
    body.current.rotation.y = -person.heading;
    ring.current?.color.set(color);
    if (arrow.current)
      arrow.current.rotation.y = -bearing(person, player.world.lena);
  });
  return (
    <group ref={root}>
      <mesh position-y={0.048} rotation-x={-Math.PI / 2}>
        <ringGeometry args={[0.53, 0.61, 32]} />
        <meshBasicMaterial ref={ring} color={color} />
      </mesh>
      <group ref={body} visible={!seated}>
        {[-0.13, 0.13].map((x) => (
          <mesh position={[x, 0.35, 0]} key={x}>
            <capsuleGeometry args={[0.108, 0.43, 3, 7]} />
            <meshLambertMaterial color="#34424c" />
          </mesh>
        ))}
        <mesh position-y={0.99}>
          <capsuleGeometry args={[0.254, 0.39, 4, 10]} />
          <meshLambertMaterial color={lena ? "#ba9ed9" : "#89a59d"} />
        </mesh>
        <mesh position-y={1.59}>
          <sphereGeometry args={[0.204, 12, 8]} />
          <meshLambertMaterial color={lena ? "#cfb6a4" : "#b3a995"} />
        </mesh>
        <mesh position={[0, 1.66, 0.018]}>
          <sphereGeometry args={[0.21, 12, 8, 0, Math.PI * 2, 0, 1.68]} />
          <meshLambertMaterial color={lena ? "#554556" : "#475553"} />
        </mesh>
      </group>
      {detection?.approaching && (
        <group ref={arrow}>
          <mesh position={[0, 0.075, -0.96]} rotation-x={-Math.PI / 2}>
            <circleGeometry args={[0.31, 3, Math.PI / 2]} />
            <meshBasicMaterial color={color} />
          </mesh>
        </group>
      )}
      <Html position={[0, 2.06, 0]} center zIndexRange={[4, 1]}>
        <span className="track-label" style={{ color }}>
          {lena
            ? seated
              ? "Lena · in car"
              : "Lena"
            : `${detection?.approaching ? "↗ " : ""}${id} · ${metres} m`}
        </span>
      </Html>
    </group>
  );
}

class SceneBoundary extends Component<
  { children: ReactNode },
  { failed: boolean }
> {
  state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  render() {
    return this.state.failed ? (
      <p className="scene-error">
        3D rendering is unavailable. Enable WebGL to view the garage.
      </p>
    ) : (
      this.props.children
    );
  }
}
export function Scene({ player, top }: { player: GaragePlayer; top: boolean }) {
  return (
    <SceneBoundary>
      <Canvas
        orthographic
        camera={{ position: [15, 16, 21], zoom: 26, near: 0.1, far: 150 }}
        dpr={[1, 1.35]}
        gl={{ antialias: true, alpha: false, powerPreference: "low-power" }}
        fallback={<p>WebGL is required for the garage view.</p>}
      >
        <color attach="background" args={["#172427"]} />
        <fog attach="fog" args={["#243438", 39, 75]} />
        <hemisphereLight
          args={["#effff4", "#94a4b0"]}
          intensity={
            1.42 + Math.min(Math.sqrt(player.signals.ambientLux / 50), 2)
          }
        />
        <directionalLight
          position={[-5, 12, 4]}
          intensity={1.85}
          color="#e5eee0"
        />
        <Architecture />
        {top && (
          <Html position={[1.8, 3.5, -17.6]} center zIndexRange={[3, 1]}>
            <span className="landmark-label">Elevator</span>
          </Html>
        )}
        <Car player={player} />
        <Ranges player={player} />
        <Person id="Lena" player={player} />
        {player.world.people.map((p) => (
          <Person key={p.id} id={p.id} player={player} />
        ))}
        <CameraRig top={top} player={player} />
      </Canvas>
    </SceneBoundary>
  );
}
