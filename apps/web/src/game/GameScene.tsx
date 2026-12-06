import { useProgress } from "@react-three/drei";
import { Canvas, useFrame, useThree } from "@react-three/fiber";
import {
  Bloom,
  EffectComposer,
  Noise,
  ToneMapping,
  Vignette,
} from "@react-three/postprocessing";
import { ToneMappingMode } from "postprocessing";
import {
  Component,
  type ReactNode,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import * as THREE from "three";
import { CarDisplay } from "./carDisplay";
import { Garage3D } from "./Garage3D";
import type { Game } from "./game";
import { liftRoute, parkedCars } from "./game";
import { elevator, GARAGE } from "./layout";
import { setLoadProgress } from "./loadProgress";
import {
  BlobShadow,
  CarBody,
  type CarRig,
  Human,
  type Pose,
  paints,
} from "./Models";

// Feed the loading screen, which lives in the main bundle.
const reportProgress = ({
  active,
  progress,
  loaded,
  total,
}: ReturnType<typeof useProgress.getState>) =>
  setLoadProgress({ active, progress, loaded, total });
reportProgress(useProgress.getState());
useProgress.subscribe(reportProgress);

const tmp = new THREE.Vector3();
const look = new THREE.Vector3();

function CameraRig({ game }: { game: Game }) {
  const { camera } = useThree();
  const pos = useRef(new THREE.Vector3(1.7, 3, 44));
  const target = useRef(new THREE.Vector3(1.7, 1, 30));
  const mode = useRef("");
  const blend = useRef(0);
  useFrame((_, rawDt) => {
    const dt = Math.min(rawDt, 0.1);
    const onFoot = game.phase === "walking" || game.phase === "exiting";
    const first = game.view === "first";
    const { car, lena } = game.world;
    let desired: THREE.Vector3;
    let aim: THREE.Vector3;
    if (!onFoot) {
      const h = game.carHeading + game.lookYaw;
      const fx = Math.sin(h);
      const fz = -Math.cos(h);
      if (first) {
        // Driver's eye: left seat, just behind the windscreen.
        const left = game.carHeading - Math.PI / 2;
        desired = tmp.set(
          car.x + Math.sin(left) * 0.45 - Math.sin(game.carHeading) * 0.25,
          1.22,
          car.z - Math.cos(left) * 0.45 + Math.cos(game.carHeading) * 0.25,
        );
        aim = look.set(
          desired.x + fx * 5,
          1.1 + game.lookPitch * 4,
          desired.z + fz * 5,
        );
      } else {
        const back = game.phase === "intro" ? 7.2 : 6.2;
        desired = tmp.set(
          car.x - fx * back,
          2.45 - game.lookPitch * 2,
          car.z - fz * back,
        );
        aim = look.set(car.x + fx * 2.5, 0.9, car.z + fz * 2.5);
      }
    } else {
      const h = lena.heading + game.lookYaw;
      const fx = Math.sin(h);
      const fz = -Math.cos(h);
      const rx = Math.cos(h);
      const rz = Math.sin(h);
      if (first) {
        desired = tmp.set(lena.x + fx * 0.12, 1.6, lena.z + fz * 0.12);
        const p = game.lookPitch;
        aim = look.set(
          desired.x + fx * 4,
          1.6 + Math.tan(p) * 4,
          desired.z + fz * 4,
        );
      } else {
        // Over the right shoulder, GTA style; pull in if a car or pillar is in the way.
        let dist = 3.1;
        while (
          dist > 0.7 &&
          game.isBlocked(
            lena.x - fx * dist + rx * 0.55,
            lena.z - fz * dist + rz * 0.55,
          )
        )
          dist -= 0.2;
        const height = 1.75 - game.lookPitch * 1.6;
        desired = tmp.set(
          lena.x - fx * dist + rx * 0.55,
          height,
          lena.z - fz * dist + rz * 0.55,
        );
        aim = look.set(
          lena.x + fx * 2 + rx * 0.4,
          1.35 + game.lookPitch * 0.8,
          lena.z + fz * 2 + rz * 0.4,
        );
      }
    }
    desired.x = THREE.MathUtils.clamp(
      desired.x,
      GARAGE.minX + 0.25,
      GARAGE.maxX - 0.25,
    );
    desired.y = THREE.MathUtils.clamp(desired.y, 0.4, GARAGE.ceiling - 0.25);
    desired.z = Math.max(desired.z, GARAGE.minZ + 0.25);
    // First person is bolted to the head: damping it would trail the moving
    // car and put the eye inside the seat. Glide only for a moment after the
    // view or the phase changes (getting in or out, pressing V).
    const key = `${first}:${onFoot}`;
    if (key !== mode.current) {
      // The very first frame snaps straight to the seat.
      blend.current = mode.current ? 0.6 : 0;
      mode.current = key;
    }
    blend.current = Math.max(0, blend.current - dt);
    const rigid = first && blend.current === 0;
    if (rigid) {
      pos.current.copy(desired);
      target.current.copy(aim);
    } else {
      const snap = first ? 18 : 5;
      pos.current.x = THREE.MathUtils.damp(pos.current.x, desired.x, snap, dt);
      pos.current.y = THREE.MathUtils.damp(pos.current.y, desired.y, snap, dt);
      pos.current.z = THREE.MathUtils.damp(pos.current.z, desired.z, snap, dt);
      target.current.x = THREE.MathUtils.damp(
        target.current.x,
        aim.x,
        snap * 1.4,
        dt,
      );
      target.current.y = THREE.MathUtils.damp(
        target.current.y,
        aim.y,
        snap * 1.4,
        dt,
      );
      target.current.z = THREE.MathUtils.damp(
        target.current.z,
        aim.z,
        snap * 1.4,
        dt,
      );
    }
    camera.position.copy(pos.current);
    camera.lookAt(target.current);
  });
  return null;
}

/** Lena's BMW, with a working driver door, head/tail lamps and hazard flashes. */
function PlayerCar({ game }: { game: Game }) {
  const root = useRef<THREE.Group>(null);
  const heads = useRef<THREE.SpotLight[]>([]);
  const rig = useRef<CarRig>(null);
  const hazard = useRef<THREE.PointLight>(null);
  const dome = useRef<THREE.PointLight>(null);
  const reverse = useRef<THREE.PointLight>(null);
  const display = useMemo(() => new CarDisplay(), []);
  const nextDraw = useRef(0);
  const flashStart = useRef<number | undefined>(undefined);
  useEffect(() => () => display.dispose(), [display]);
  const targets = useMemo(
    () =>
      [-0.7, 0.7].map((x) => {
        const o = new THREE.Object3D();
        // Aim low so the beams pool on the floor ahead, like dipped lights.
        o.position.set(x * 1.6, 0, 9);
        return o;
      }),
    [],
  );
  const onRig = useCallback(
    (r: CarRig) => {
      rig.current = r;
      // The centre display shows the live surround view instead of a photo.
      if (r.screen) {
        r.screen.map = display.texture;
        r.screen.emissiveMap = display.texture;
        r.screen.emissive.set("#ffffff");
        r.screen.emissiveIntensity = 0.9;
        r.screen.color.set("#ffffff");
        r.screen.needsUpdate = true;
      }
    },
    [display],
  );
  useFrame(({ clock }, dt) => {
    const s = game.signals;
    const { car } = game.world;
    root.current?.position.set(car.x, 0, car.z);
    if (root.current) root.current.rotation.y = Math.PI - game.carHeading;
    // Start each flash sequence on a lit phase: 0.6 s per flash.
    if (!s.flashing) flashStart.current = undefined;
    else flashStart.current ??= clock.elapsedTime;
    const blink =
      flashStart.current !== undefined &&
      (clock.elapsedTime - flashStart.current) % 0.6 < 0.32;
    const beams = s.headlights || blink;
    for (const light of heads.current) light.intensity = beams ? 150 : 0;
    const braking = game.phase === "intro" && game.braking;
    const reversing = game.phase === "intro" && game.gear === "R";
    if (reverse.current) reverse.current.intensity = reversing ? 5 : 0;
    if (clock.elapsedTime >= nextDraw.current) {
      // On foot the display is rarely in view: refresh it slowly.
      const onFoot = game.phase === "walking" || game.phase === "exiting";
      // While Mara speaks, her level meter on the display needs more frames.
      const talking = !onFoot && game.voiceState === "speaking";
      nextDraw.current =
        clock.elapsedTime + (onFoot ? 1 : talking ? 1 / 15 : 0.15);
      display.draw(game, performance.now());
    }
    const r = rig.current;
    if (r) {
      if (r.steeringWheel) r.steeringWheel.rotation.z = -game.steer;
      for (const wheel of r.frontWheels) wheel.rotation.y = -game.wheelAngle;
      for (const m of r.headLamps) m.emissiveIntensity = beams ? 6 : 0.15;
      for (const m of r.tailLamps)
        m.emissiveIntensity = braking ? 8 : s.ignition || blink ? 3.5 : 0.2;
      // See-through glass from the driver's seat, tinted from outside.
      const inside =
        game.view === "first" &&
        game.phase !== "walking" &&
        game.phase !== "exiting";
      for (const m of r.glass) m.opacity = inside ? 0.12 : 0.62;
      if (r.door)
        r.door.rotation.y = THREE.MathUtils.damp(
          r.door.rotation.y,
          s.driverDoor === "open" ? -1.05 : 0,
          6,
          dt,
        );
    }
    if (hazard.current) hazard.current.intensity = blink ? 6 : 0;
    if (dome.current)
      dome.current.intensity =
        s.driverDoor === "open" || (game.phase === "parked" && !s.ignition)
          ? 2.2
          : game.view === "first" && game.phase !== "walking"
            ? 0.8
            : 0;
  });
  return (
    <group ref={root}>
      <BlobShadow w={2.5} d={5.4} opacity={0.85} />
      <CarBody paint="#eceeee" detailed rig={onRig} />
      {targets.map((t) => (
        <primitive key={t.uuid} object={t} />
      ))}
      {[-0.7, 0.7].map((x, i) => (
        <spotLight
          key={x}
          ref={(l) => {
            if (l) heads.current[i] = l;
          }}
          position={[x, 0.72, 2.35]}
          target={targets[i]}
          angle={0.62}
          penumbra={0.6}
          distance={30}
          decay={1.25}
          color="#eef5ff"
          castShadow={i === 0}
          shadow-mapSize={[1024, 1024]}
        />
      ))}
      <pointLight
        ref={hazard}
        position={[0, 1.3, 0]}
        color="#ffb347"
        distance={9}
        intensity={0}
      />
      <pointLight
        ref={reverse}
        position={[0, 0.7, -2.7]}
        color="#f4f8ff"
        distance={7}
        intensity={0}
      />
      <pointLight
        ref={dome}
        position={[0.25, 1.3, 0.1]}
        color="#ffd8a8"
        distance={3.5}
        intensity={0}
      />
    </group>
  );
}

/** Parked cars; the stranger's car lights up once he has got in. */
function ParkedCars({ game }: { game: Game }) {
  const rigs = useRef(new Map<string, CarRig>());
  const lit = useRef<string | undefined>(undefined);
  const onRig = useMemo(
    () =>
      new Map(
        parkedCars.map((car) => [
          car.id,
          (r: CarRig) => {
            rigs.current.set(car.id, r);
          },
        ]),
      ),
    [],
  );
  useFrame(() => {
    const s = game.stranger;
    const id = s.stage === "gone" ? s.car?.id : undefined;
    if (id === lit.current) return;
    for (const [carId, r] of rigs.current) {
      const on = carId === id;
      for (const m of r.headLamps) m.emissiveIntensity = on ? 5 : 0.04;
      for (const m of r.tailLamps) m.emissiveIntensity = on ? 3 : 0.04;
    }
    lit.current = id;
  });
  return (
    <group>
      {parkedCars.map((car) => (
        <group
          key={car.id}
          position={[car.x, 0, car.z]}
          rotation-y={Math.PI - car.heading}
        >
          <BlobShadow w={2.4} d={5.2} opacity={0.8} />
          <CarBody
            paint={paints[car.variant % paints.length] ?? "#333"}
            rig={onRig.get(car.id)}
          />
        </group>
      ))}
    </group>
  );
}

/** A soft pulsing marker over the lift, like a GTA objective blip. */
const ROUTE_STEP = 0.75;
const chevron = (() => {
  const shape = new THREE.Shape();
  shape.moveTo(-0.32, -0.1);
  shape.lineTo(0, 0.2);
  shape.lineTo(0.32, -0.1);
  shape.lineTo(0.32, -0.26);
  shape.lineTo(0, 0.04);
  shape.lineTo(-0.32, -0.26);
  shape.closePath();
  const geometry = new THREE.ShapeGeometry(shape);
  // Lie flat, pointing north (-z) before each instance turns it.
  geometry.rotateX(-Math.PI / 2);
  return geometry;
})();

/**
 * The way to the lift, painted on the floor like a car's AR navigation:
 * amber chevrons from the driver door, with a pulse running towards the lift.
 */
function LiftRoute({ game }: { game: Game }) {
  const mesh = useRef<THREE.InstancedMesh>(null);
  const marks = useRef<{ s: number }[]>([]);
  const builtFor = useRef("");
  const colour = useMemo(() => new THREE.Color(), []);
  useFrame(({ clock }) => {
    const m = mesh.current;
    if (!m) return;
    m.visible =
      (game.phase === "parked" ||
        game.phase === "exiting" ||
        game.phase === "walking") &&
      !game.arrived;
    if (!m.visible || !m.instanceColor) return;
    // Lay the chevrons once the car stands still in its bay.
    const { car } = game.world;
    const key = `${car.x.toFixed(2)},${car.z.toFixed(2)},${game.carHeading.toFixed(2)}`;
    if (builtFor.current !== key) {
      builtFor.current = key;
      const route = liftRoute(car, game.carHeading);
      const o = new THREE.Object3D();
      const placed: { s: number }[] = [];
      let travelled = 0;
      let next = 0.6;
      for (let i = 1; i < route.length; i++) {
        const a = route[i - 1];
        const b = route[i];
        if (!a || !b) continue;
        const dx = b.x - a.x;
        const dz = b.z - a.z;
        const length = Math.hypot(dx, dz);
        while (next <= travelled + length && placed.length < 64) {
          const d = next - travelled;
          o.position.set(
            a.x + (dx * d) / length,
            0.025,
            a.z + (dz * d) / length,
          );
          o.rotation.set(0, Math.atan2(-dx, -dz), 0);
          o.updateMatrix();
          m.setMatrixAt(placed.length, o.matrix);
          placed.push({ s: next });
          next += ROUTE_STEP;
        }
        travelled += length;
      }
      marks.current = placed;
      m.count = placed.length;
      m.instanceMatrix.needsUpdate = true;
    }
    // A pulse runs along the route towards the lift.
    const head = (clock.elapsedTime * 7) % 34;
    marks.current.forEach((mark, i) => {
      const behind = head - mark.s;
      const pulse = behind >= 0 && behind < 3.5 ? 1 - behind / 3.5 : 0;
      colour.setRGB(
        0.45 + pulse * 0.55,
        0.27 + pulse * 0.45,
        0.05 + pulse * 0.25,
      );
      m.setColorAt(i, colour);
    });
    m.instanceColor.needsUpdate = true;
  });
  return (
    <instancedMesh
      ref={(m) => {
        mesh.current = m;
        // Allocate per-instance colours before the first frame.
        if (m && !m.instanceColor) {
          m.setColorAt(0, new THREE.Color("#ffb547"));
          m.count = 0;
        }
      }}
      args={[chevron, undefined, 64]}
      frustumCulled={false}
      renderOrder={2}
    >
      <meshBasicMaterial
        toneMapped={false}
        transparent
        opacity={0.9}
        depthWrite={false}
        polygonOffset
        polygonOffsetFactor={-2}
      />
    </instancedMesh>
  );
}

function ObjectiveMarker({ game }: { game: Game }) {
  const ref = useRef<THREE.Group>(null);
  useFrame(({ clock }) => {
    if (!ref.current) return;
    ref.current.visible = game.phase === "walking" && !game.arrived;
    ref.current.position.y = 1.9 + Math.sin(clock.elapsedTime * 2.4) * 0.08;
    ref.current.rotation.y = clock.elapsedTime * 1.2;
  });
  return (
    <group ref={ref} position={[elevator.x, 1.9, elevator.z]}>
      <mesh rotation-x={Math.PI}>
        <coneGeometry args={[0.18, 0.34, 4]} />
        <meshBasicMaterial color="#ffcf3f" toneMapped={false} />
      </mesh>
      <mesh position-y={-1.88} rotation-x={-Math.PI / 2}>
        <ringGeometry args={[0.7, 0.85, 40]} />
        <meshBasicMaterial
          color="#ffcf3f"
          transparent
          opacity={0.5}
          toneMapped={false}
        />
      </mesh>
    </group>
  );
}

function poseOf(game: Game): Pose {
  const lena = game.world.lena as typeof game.world.lena & {
    running?: boolean;
  };
  if (lena.moving) return lena.running ? "run" : "walk";
  return "idle";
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
        3D rendering is unavailable. Enable WebGL to play.
      </p>
    ) : (
      this.props.children
    );
  }
}

export type Quality = "high" | "low";

export function initialQuality(): Quality {
  const forced = new URLSearchParams(location.search).get("quality");
  return forced === "low" || forced === "high" ? forced : "high";
}

/** Drops to the low preset if the first seconds run below ~24 fps. */
export function QualityGovernor({
  quality,
  setQuality,
}: {
  quality: Quality;
  setQuality: (q: Quality) => void;
}) {
  const { gl } = useThree();
  const stats = useRef({ time: 0, frames: 0, skip: 30 });
  useEffect(() => {
    gl.shadowMap.enabled = quality === "high";
  }, [gl, quality]);
  useFrame((_, dt) => {
    if (
      quality === "low" ||
      new URLSearchParams(location.search).has("quality")
    )
      return;
    const s = stats.current;
    if (s.skip > 0) {
      s.skip--;
      return;
    }
    s.time += dt;
    s.frames++;
    if (s.time > 3) {
      if (s.frames / s.time < 24) setQuality("low");
      s.time = s.frames = 0;
      s.skip = 1e9;
    }
  });
  return null;
}

/**
 * Steps the game first in every rendered frame, so nothing reads a
 * half-updated state. The clock starts only once the models have loaded and
 * their shaders are compiled: otherwise the drive-in would begin with
 * placeholder cars and stutter while the GPU catches up.
 */
function GameLoop({
  onFrame,
  onReady,
}: {
  onFrame: (dt: number) => void;
  onReady: () => void;
}) {
  const { active } = useProgress();
  const { gl, scene, camera } = useThree();
  const stage = useRef<"loading" | "compiling" | "running">("loading");
  const idleFrames = useRef(0);
  const waited = useRef(0);
  useFrame((_, dt) => {
    if (stage.current === "running") {
      onFrame(dt);
      return;
    }
    idleFrames.current = active ? 0 : idleFrames.current + 1;
    waited.current += dt;
    // A model that never finishes must not hold the game forever.
    if (
      stage.current === "loading" &&
      (idleFrames.current > 3 || waited.current > 20)
    ) {
      stage.current = "compiling";
      void gl
        .compileAsync(scene, camera)
        .catch(() => undefined)
        .finally(() => {
          stage.current = "running";
          onReady();
        });
    }
  }, -10);
  return null;
}

export function GameScene({
  game,
  onFrame,
  onReady,
}: {
  game: Game;
  onFrame: (dt: number) => void;
  onReady: () => void;
}) {
  const [quality, setQuality] = useState<Quality>(initialQuality);
  return (
    <SceneBoundary>
      <Canvas
        shadows={quality === "high"}
        camera={{ fov: 58, near: 0.05, far: 120, position: [1.7, 3, 44] }}
        dpr={[1, 1.5]}
        gl={{ antialias: false, powerPreference: "high-performance" }}
      >
        <color attach="background" args={["#040607"]} />
        <fogExp2 attach="fog" args={["#0a0f12", 0.032]} />
        <GameLoop onFrame={onFrame} onReady={onReady} />
        <hemisphereLight args={["#a9bccb", "#24272a", 0.85]} />
        <Garage3D quality={quality} />
        <QualityGovernor quality={quality} setQuality={setQuality} />
        <ParkedCars game={game} />
        <PlayerCar game={game} />
        <Human
          who="lena"
          walker={() =>
            game.phase === "walking" || game.phase === "exiting"
              ? game.world.lena
              : undefined
          }
          pose={() => poseOf(game)}
          visible={() => game.view === "third"}
        />
        <Human
          who="stranger"
          walker={() =>
            game.world.people.find((p) => p.id === game.stranger.id)
          }
          pose={() => (game.stranger.moving ? "walk" : "idle")}
        />
        {[0, 1, 2].map((slot) => (
          <Human
            key={slot}
            who="stranger"
            walker={() => game.visitors[slot]}
            pose={() => {
              const v = game.visitors[slot];
              return !v?.moving ? "idle" : v.running ? "run" : "walk";
            }}
          />
        ))}
        <ObjectiveMarker game={game} />
        <LiftRoute game={game} />
        <CameraRig game={game} />
        {quality === "high" && (
          <EffectComposer multisampling={4}>
            <Bloom
              mipmapBlur
              luminanceThreshold={0.85}
              luminanceSmoothing={0.2}
              intensity={0.9}
            />
            <Noise opacity={0.035} />
            <Vignette eskil={false} offset={0.25} darkness={0.75} />
            <ToneMapping mode={ToneMappingMode.ACES_FILMIC} />
          </EffectComposer>
        )}
      </Canvas>
    </SceneBoundary>
  );
}
