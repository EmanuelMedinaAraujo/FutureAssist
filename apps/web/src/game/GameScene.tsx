import { cameras } from "@night-companion/shared";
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
import { bearing, CAMERA_HEIGHT, cameraPose } from "../garage/perception";
import { type CameraName, type Exposure, registerShooter } from "./cameraShots";
import { CarDisplay } from "./carDisplay";
import { Garage3D } from "./Garage3D";
import type { Game } from "./game";
import { parkedCars } from "./game";
import { CAR_HALF, elevator, elevatorDoor, GARAGE, LIFT_SHAFT } from "./layout";
import { setLoadProgress } from "./loadProgress";
import {
  AfterModels,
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
    if (game.phase === "lift") {
      // The ending: a still shot of the lift doors from the lobby.
      desired = tmp.set(1.4, 1.65, elevatorDoor.z + 5.4);
      aim = look.set(0, 1.2, elevatorDoor.z - 0.6);
    } else if (!onFoot) {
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
      const onFoot = game.phase !== "intro" && game.phase !== "parked";
      // Mara's orb on the display breathes and pulses: give it more frames.
      const talking = !onFoot && game.voiceState !== "off" && !game.callOnPhone;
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
        (game.phase === "intro" || game.phase === "parked");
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
          : game.view === "first" &&
              (game.phase === "intro" || game.phase === "parked")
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

/** The mirror face of the car model, in car space (metres, forward/up). */
const MIRROR = { forward: 0.44, height: 1.287, width: 0.258, tall: 0.057 };
const MIRROR_GAIN = 7;

/** A rounded mirror face with UVs spanning the whole rectangle. */
function mirrorGeometry() {
  const w = MIRROR.width / 2;
  const h = MIRROR.tall / 2;
  const r = 0.018;
  const shape = new THREE.Shape();
  shape.moveTo(-w + r, -h);
  shape.lineTo(w - r, -h);
  shape.quadraticCurveTo(w, -h, w, -h + r);
  shape.lineTo(w, h - r);
  shape.quadraticCurveTo(w, h, w - r, h);
  shape.lineTo(-w + r, h);
  shape.quadraticCurveTo(-w, h, -w, h - r);
  shape.lineTo(-w, -h + r);
  shape.quadraticCurveTo(-w, -h, -w + r, -h);
  const geometry = new THREE.ShapeGeometry(shape, 6);
  const position = geometry.getAttribute("position");
  const uv = geometry.getAttribute("uv");
  for (let i = 0; i < position.count; i++)
    uv.setXY(
      i,
      position.getX(i) / (2 * w) + 0.5,
      position.getY(i) / (2 * h) + 0.5,
    );
  return geometry;
}

/**
 * The rear-view mirror shows a roof camera at the back of the car, like a
 * digital mirror: the garage behind stays readable instead of the dark cabin.
 * It only renders from the driver's seat.
 */
function RearMirror({ game }: { game: Game }) {
  const { gl, scene } = useThree();
  const { mesh, camera, target } = useMemo(() => {
    const target = new THREE.WebGLRenderTarget(512, 112, {
      type: THREE.HalfFloatType,
    });
    // A mirror is flipped left to right.
    target.texture.wrapS = THREE.RepeatWrapping;
    target.texture.repeat.x = -1;
    const mesh = new THREE.Mesh(
      mirrorGeometry(),
      // A camera mirror exposes for the dark garage, like the real ones.
      new THREE.MeshBasicMaterial({
        map: target.texture,
        color: new THREE.Color().setScalar(MIRROR_GAIN),
      }),
    );
    mesh.visible = false;
    const camera = new THREE.PerspectiveCamera(
      16,
      MIRROR.width / MIRROR.tall,
      0.2,
      80,
    );
    return { mesh, camera, target };
  }, []);
  useEffect(
    () => () => {
      target.dispose();
      mesh.geometry.dispose();
      (mesh.material as THREE.Material).dispose();
    },
    [mesh, target],
  );
  const frame = useRef(0);
  useFrame(() => {
    const seated =
      game.view === "first" &&
      (game.phase === "intro" || game.phase === "parked");
    mesh.visible = seated;
    if (!seated) return;
    const { car } = game.world;
    const h = game.carHeading;
    const fx = Math.sin(h);
    const fz = -Math.cos(h);
    mesh.position.set(
      car.x + fx * MIRROR.forward,
      MIRROR.height,
      car.z + fz * MIRROR.forward,
    );
    mesh.rotation.set(0, -h, 0);
    // Every other frame is enough for a mirror.
    if (frame.current++ % 2) return;
    const back = CAR_HALF.length + 0.1;
    camera.position.set(car.x - fx * back, 1.45, car.z - fz * back);
    camera.lookAt(car.x - fx * 12, 1.05, car.z - fz * 12);
    mesh.visible = false;
    const previous = gl.getRenderTarget();
    gl.setRenderTarget(target);
    gl.render(scene, camera);
    gl.setRenderTarget(previous);
    mesh.visible = true;
  });
  return <primitive object={mesh} />;
}

/** The lift doors slide into the frame as the ending plays. */
function LiftDoors({ game }: { game: Game }) {
  const left = useRef<THREE.Mesh>(null);
  const right = useRef<THREE.Mesh>(null);
  const leaf = LIFT_SHAFT.half;
  useFrame(() => {
    const open = game.liftDoors * leaf;
    if (left.current)
      left.current.position.x = elevatorDoor.x - leaf / 2 - open;
    if (right.current)
      right.current.position.x = elevatorDoor.x + leaf / 2 + open;
  });
  return (
    <group>
      {[left, right].map((ref, i) => (
        <mesh
          key={i === 0 ? "left" : "right"}
          ref={ref}
          position={[
            elevatorDoor.x + (i === 0 ? -leaf / 2 : leaf / 2),
            LIFT_SHAFT.height / 2,
            LIFT_SHAFT.doorZ,
          ]}
        >
          <boxGeometry args={[leaf - 0.01, LIFT_SHAFT.height, 0.04]} />
          <meshStandardMaterial
            color="#b9c2c6"
            metalness={0.95}
            roughness={0.22}
          />
        </mesh>
      ))}
    </group>
  );
}

/** A soft pulsing marker over the lift, like a GTA objective blip. */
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

/** A camera still: 16:9, about 110° across, like a surround-view camera. */
const SHOT = {
  width: 640,
  height: 360,
  across: (130 * Math.PI) / 180,
  pan: (30 * Math.PI) / 180,
};

/**
 * Renders a still from one of the car's four surround cameras and marks the
 * people that camera detected. Requests are served inside a frame, before
 * the main render overwrites the canvas, so the view never flashes on screen.
 */
function CarCameraShots({ game }: { game: Game }) {
  const { gl, scene } = useThree();
  const pending = useRef<
    { camera: CameraName; resolve: (shot?: Exposure) => void }[]
  >([]);
  const camera = useMemo(
    () => new THREE.PerspectiveCamera(60, 16 / 9, 0.05, 60),
    [],
  );
  useEffect(
    () =>
      registerShooter(
        (name) =>
          new Promise((resolve) =>
            pending.current.push({ camera: name, resolve }),
          ),
      ),
    [],
  );
  useFrame(() => {
    const request = pending.current.shift();
    if (!request) return;
    try {
      request.resolve(expose(request.camera));
    } catch {
      request.resolve(undefined);
    }
  });

  function expose(name: CameraName): Exposure | undefined {
    const index = cameras.indexOf(name);
    const pose = cameraPose(game.world.car, index);
    const fx = Math.sin(pose.heading);
    const fz = -Math.cos(pose.heading);
    // Just outside the bumper or the door, so the car itself is out of view.
    const out =
      (index % 2 === 0 ? CAR_HALF.length : CAR_HALF.width) +
      0.06 -
      (index % 2 === 0 ? 1.9 : 0.92);
    camera.position.set(pose.x + fx * out, CAMERA_HEIGHT, pose.z + fz * out);
    const detected = new Map<string, (typeof game.detections)[number]>();
    for (const d of game.detections)
      if (d.camera === name) detected.set(d.trackId, d);
    // Like a real surround view, the still is a virtual view cut from the
    // fisheye: it turns up to 30° towards the nearest detected person (or
    // Lena, when only she is in view), so someone at the edge of the
    // fisheye still ends up in the picture.
    const nearest = [...detected.values()].sort(
      (a, b) => a.distance - b.distance,
    )[0];
    const seesLena = game.userCameras.includes(name);
    const target =
      (nearest && game.world.people.find((p) => p.id === nearest.trackId)) ??
      (seesLena ? game.world.lena : undefined);
    let pan = 0;
    if (target) {
      const turn = bearing(camera.position, target) - pose.heading;
      pan = THREE.MathUtils.clamp(
        Math.atan2(Math.sin(turn), Math.cos(turn)),
        -SHOT.pan,
        SHOT.pan,
      );
    }
    const vx = Math.sin(pose.heading + pan);
    const vz = -Math.cos(pose.heading + pan);
    camera.lookAt(
      camera.position.x + vx * 10,
      CAMERA_HEIGHT - 0.35,
      camera.position.z + vz * 10,
    );
    const canvas = gl.domElement;
    const cw = canvas.width;
    const ch = canvas.height;
    if (!cw || !ch) return;
    // The still is the centre 16:9 band of the canvas.
    let sw = cw;
    let sh = (cw * 9) / 16;
    if (sh > ch) {
      sh = ch;
      sw = (ch * 16) / 9;
    }
    const sx = (cw - sw) / 2;
    const sy = (ch - sh) / 2;
    const halfAcross = Math.atan((Math.tan(SHOT.across / 2) * cw) / sw);
    camera.aspect = cw / ch;
    camera.fov = THREE.MathUtils.radToDeg(
      2 * Math.atan(Math.tan(halfAcross) / camera.aspect),
    );
    camera.updateProjectionMatrix();
    camera.updateMatrixWorld();

    const previous = gl.getRenderTarget();
    gl.setRenderTarget(null);
    gl.render(scene, camera);
    gl.setRenderTarget(previous);

    const still = document.createElement("canvas");
    still.width = SHOT.width;
    still.height = SHOT.height;
    const c = still.getContext("2d");
    if (!c) return;
    // Night cameras run at high gain: brighter, flatter and nearly grey.
    c.filter = "grayscale(0.6) brightness(2.4) contrast(1.12)";
    c.drawImage(canvas, sx, sy, sw, sh, 0, 0, SHOT.width, SHOT.height);
    c.filter = "none";

    const toStill = (x: number, y: number, z: number) => {
      const v = new THREE.Vector3(x, y, z).project(camera);
      return {
        x: (((v.x + 1) / 2) * cw - sx) * (SHOT.width / sw),
        y: (((1 - v.y) / 2) * ch - sy) * (SHOT.height / sh),
        front: v.z < 1,
      };
    };
    // The fisheye detects more than the still shows; report only who is in it.
    const people: (typeof game.detections)[number][] = [];
    // Sideways from the camera's view, to give each box its width.
    const sideX = -vz * 0.32;
    const sideZ = vx * 0.32;
    c.lineWidth = 3;
    c.font = "700 17px Overpass, system-ui, sans-serif";
    c.textBaseline = "bottom";
    /** Boxes someone standing at x, z; false when they are out of frame. */
    const mark = (px: number, pz: number, label: string, colour: string) => {
      const corners = [
        toStill(px - sideX, 0, pz - sideZ),
        toStill(px + sideX, 1.8, pz + sideZ),
      ];
      if (!corners.every((p) => p.front)) return false;
      const [a, b] = corners as [
        (typeof corners)[number],
        (typeof corners)[number],
      ];
      const x = Math.min(a.x, b.x);
      const y = Math.min(a.y, b.y);
      const w = Math.abs(a.x - b.x);
      const h = Math.abs(a.y - b.y);
      if (x + w < 0 || x > SHOT.width) return false;
      c.strokeStyle = colour;
      c.strokeRect(x, y, w, h);
      const width = c.measureText(label).width + 12;
      c.fillStyle = colour;
      c.fillRect(x, y - 24, width, 24);
      c.fillStyle = "#0b0f12";
      c.fillText(label, x + 6, y - 3);
      return true;
    };
    for (const d of detected.values()) {
      const person = game.world.people.find((p) => p.id === d.trackId);
      if (!person) continue;
      const colour = d.approaching ? "#ff5a4f" : "#ffb547";
      if (mark(person.x, person.z, `Person · ${d.distance_m} m`, colour))
        people.push(d);
    }
    const showsYou =
      seesLena && mark(game.world.lena.x, game.world.lena.z, "You", "#6cc4ff");
    // Camera name and a running clock, like the car's own recordings.
    const seconds = Math.floor(game.clock) % 60;
    c.fillStyle = "rgba(0,0,0,0.55)";
    c.fillRect(0, 0, SHOT.width, 30);
    c.fillStyle = "#eef3f5";
    c.font = "800 16px Overpass, system-ui, sans-serif";
    c.textBaseline = "middle";
    c.fillText(`${name.toUpperCase()} CAMERA`, 12, 16);
    c.textAlign = "right";
    c.fillText(
      `B2 · 23:${String(47 + Math.floor(game.clock / 60)).padStart(2, "0")}:${String(seconds).padStart(2, "0")}`,
      SHOT.width - 12,
      16,
    );
    return {
      camera: name,
      showsYou,
      image: still.toDataURL("image/jpeg", 0.75),
      people: people.map((d) => ({
        trackId: d.trackId,
        distance_m: d.distance_m,
        direction: d.direction,
        approaching: d.approaching,
      })),
    };
  }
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
      // Hidden people (visitors, the stranger) and the ending's lift would
      // otherwise compile when they first appear, freezing the game for
      // seconds on software rendering. Lights stay as they are: the light
      // count is part of every shader.
      const hidden: THREE.Object3D[] = [];
      scene.traverse((o) => {
        if (!o.visible && !(o as THREE.Light).isLight) {
          hidden.push(o);
          o.visible = true;
        }
      });
      const compiled = [gl.compileAsync(scene, camera)];
      // The mirror renders into a texture, which needs its own variant.
      const offscreen = new THREE.WebGLRenderTarget(1, 1, {
        type: THREE.HalfFloatType,
      });
      const previous = gl.getRenderTarget();
      gl.setRenderTarget(offscreen);
      compiled.push(gl.compileAsync(scene, camera));
      gl.setRenderTarget(previous);
      for (const o of hidden) o.visible = false;
      void Promise.all(compiled)
        .catch(() => undefined)
        .then(() => offscreen.dispose())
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
        <AfterModels>
          <GameLoop onFrame={onFrame} onReady={onReady} />
        </AfterModels>
        <hemisphereLight args={["#a9bccb", "#24272a", 0.85]} />
        <Garage3D quality={quality} />
        <QualityGovernor quality={quality} setQuality={setQuality} />
        <ParkedCars game={game} />
        <PlayerCar game={game} />
        <Human
          who="lena"
          walker={() =>
            game.phase === "walking" ||
            game.phase === "exiting" ||
            game.phase === "lift"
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
          pose={() =>
            !game.stranger.moving
              ? "idle"
              : game.stranger.speed > 2.6
                ? "run"
                : "walk"
          }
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
        <RearMirror game={game} />
        <CarCameraShots game={game} />
        <LiftDoors game={game} />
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
