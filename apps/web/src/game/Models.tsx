import { useGLTF } from "@react-three/drei";
import { useFrame } from "@react-three/fiber";
import {
  Component,
  type ReactNode,
  Suspense,
  useEffect,
  useMemo,
  useRef,
} from "react";
import * as THREE from "three";
import { clone as cloneSkinned } from "three/addons/utils/SkeletonUtils.js";
import type { Walker } from "../garage/perception";
import { blobShadow } from "./textures";

export const MODELS = {
  lena: "/models/lena.glb",
  stranger: "/models/stranger.glb",
  car: "/models/bmw-neue-klasse.glb",
  carLod: "/models/bmw-neue-klasse-lod.glb",
};

/**
 * Renders its children once every model has loaded and is ready to mount
 * (or one has failed), so the scene can compile their shaders up front.
 */
export function AfterModels({ children }: { children: ReactNode }) {
  return (
    <ModelBoundary fallback={children}>
      <Suspense fallback={null}>
        <LoadModels />
        {children}
      </Suspense>
    </ModelBoundary>
  );
}

function LoadModels() {
  useGLTF(MODELS.lena);
  useGLTF(MODELS.stranger);
  useGLTF(MODELS.car);
  useGLTF(MODELS.carLod);
  return null;
}

/** Falls back to the procedural model when a .glb is missing or broken. */
class ModelBoundary extends Component<
  { fallback: ReactNode; children: ReactNode },
  { failed: boolean }
> {
  state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  render() {
    return this.state.failed ? this.props.fallback : this.props.children;
  }
}

export function WithFallback({
  fallback,
  children,
}: {
  fallback: ReactNode;
  children: ReactNode;
}) {
  return (
    <ModelBoundary fallback={fallback}>
      <Suspense fallback={fallback}>{children}</Suspense>
    </ModelBoundary>
  );
}

export function BlobShadow({
  w,
  d,
  opacity = 0.7,
}: {
  w: number;
  d: number;
  opacity?: number;
}) {
  return (
    <mesh rotation-x={-Math.PI / 2} position-y={0.01} renderOrder={1}>
      <planeGeometry args={[w, d]} />
      <meshBasicMaterial
        map={blobShadow()}
        transparent
        opacity={opacity}
        depthWrite={false}
      />
    </mesh>
  );
}

export type Pose = "idle" | "walk" | "run" | "phone" | "sit";

/* ------------------------------------------------------------------ humans */

function GltfHuman({
  url,
  pose,
  visible,
}: {
  url: string;
  pose: () => Pose;
  visible: () => boolean;
}) {
  const gltf = useGLTF(url);
  const scene = useMemo(() => {
    const copy = cloneSkinned(gltf.scene);
    copy.traverse((o) => {
      if ((o as THREE.Mesh).isMesh) {
        o.castShadow = true;
        o.frustumCulled = false;
      }
    });
    return copy;
  }, [gltf.scene]);
  const mixer = useMemo(() => new THREE.AnimationMixer(scene), [scene]);
  const actions = useMemo(
    () =>
      new Map(
        gltf.animations.map((clip) => [clip.name, mixer.clipAction(clip)]),
      ),
    [gltf.animations, mixer],
  );
  const current = useRef<string>("");
  useEffect(() => () => void mixer.stopAllAction(), [mixer]);
  useFrame((_, dt) => {
    scene.visible = visible();
    const wanted = pose();
    const name = actions.has(wanted)
      ? wanted
      : wanted === "run" && actions.has("walk")
        ? "walk"
        : "idle";
    if (name !== current.current) {
      const next = actions.get(name);
      const prev = actions.get(current.current);
      if (next) {
        next.reset().setEffectiveWeight(1).fadeIn(0.25).play();
        prev?.fadeOut(0.25);
      }
      current.current = name;
    }
    mixer.update(dt);
  });
  return <primitive object={scene} />;
}

/** Simple procedural figure used until (or if) the rigged model loads. */
function ProceduralHuman({
  coat,
  hair,
  pose,
  visible,
}: {
  coat: string;
  hair: string;
  pose: () => Pose;
  visible: () => boolean;
}) {
  const root = useRef<THREE.Group>(null);
  const legs = useRef<(THREE.Mesh | null)[]>([]);
  const arms = useRef<(THREE.Mesh | null)[]>([]);
  useFrame(({ clock }) => {
    if (!root.current) return;
    root.current.visible = visible();
    const p = pose();
    const speed = p === "run" ? 11 : 7;
    const swing =
      p === "walk" || p === "run"
        ? Math.sin(clock.elapsedTime * speed) * (p === "run" ? 0.7 : 0.45)
        : 0;
    legs.current.forEach((leg, i) => {
      if (leg) leg.rotation.x = i ? swing : -swing;
    });
    arms.current.forEach((arm, i) => {
      if (arm) arm.rotation.x = i ? -swing * 0.8 : swing * 0.8;
    });
    root.current.position.y =
      p === "walk" || p === "run"
        ? Math.abs(Math.sin(clock.elapsedTime * speed)) * 0.04
        : 0;
  });
  return (
    <group ref={root}>
      {[-0.1, 0.1].map((x, i) => (
        <group key={x} position={[x, 0.86, 0]}>
          <mesh
            ref={(m) => {
              legs.current[i] = m;
            }}
            position-y={0}
            castShadow
          >
            <capsuleGeometry args={[0.075, 0.72, 4, 8]} />
            <meshStandardMaterial color="#22262b" roughness={0.8} />
          </mesh>
        </group>
      ))}
      <mesh position-y={1.2} castShadow>
        <capsuleGeometry args={[0.19, 0.42, 4, 12]} />
        <meshStandardMaterial color={coat} roughness={0.75} />
      </mesh>
      {[-0.25, 0.25].map((x, i) => (
        <mesh
          key={x}
          ref={(m) => {
            arms.current[i] = m;
          }}
          position={[x, 1.2, 0]}
          castShadow
        >
          <capsuleGeometry args={[0.055, 0.52, 4, 8]} />
          <meshStandardMaterial color={coat} roughness={0.75} />
        </mesh>
      ))}
      <mesh position-y={1.6} castShadow>
        <sphereGeometry args={[0.12, 16, 12]} />
        <meshStandardMaterial color="#c9a189" roughness={0.6} />
      </mesh>
      <mesh position={[0, 1.65, -0.02]}>
        <sphereGeometry args={[0.13, 16, 12, 0, Math.PI * 2, 0, 1.9]} />
        <meshStandardMaterial color={hair} roughness={0.7} />
      </mesh>
    </group>
  );
}

export function Human({
  who,
  walker,
  pose,
  visible = () => true,
}: {
  who: "lena" | "stranger";
  walker: () => Walker | undefined;
  pose: () => Pose;
  visible?: () => boolean;
}) {
  const root = useRef<THREE.Group>(null);
  useFrame(() => {
    const w = walker();
    if (!root.current) return;
    root.current.visible = Boolean(w);
    if (!w) return;
    root.current.position.set(w.x, 0, w.z);
    // Models face +Z; heading 0 faces north (-Z).
    root.current.rotation.y = Math.PI - w.heading;
  });
  const fallback =
    who === "lena" ? (
      <ProceduralHuman
        coat="#7a5c8f"
        hair="#3a2a22"
        pose={pose}
        visible={visible}
      />
    ) : (
      <ProceduralHuman
        coat="#2b2f35"
        hair="#1d1d1d"
        pose={pose}
        visible={visible}
      />
    );
  return (
    <group ref={root}>
      <BlobShadow w={0.9} d={0.9} opacity={0.6} />
      <WithFallback fallback={fallback}>
        <GltfHuman url={MODELS[who]} pose={pose} visible={visible} />
      </WithFallback>
    </group>
  );
}

/* -------------------------------------------------------------------- cars */

export const paints = [
  "#1d2a3a",
  "#8c9196",
  "#e7e7e2",
  "#5a1b1f",
  "#2a2d30",
  "#3d4f3a",
  "#b6b9bb",
];

export type CarRig = {
  /** Rotate to open; negative swings the driver door outwards. */
  door?: THREE.Object3D;
  /** Spin with rotation.z; positive turns the wheel anticlockwise for the driver. */
  steeringWheel?: THREE.Object3D;
  /** Rotate with rotation.y; positive steers left. */
  frontWheels: THREE.Object3D[];
  /** The centre display; its texture can be replaced. */
  screen?: THREE.MeshStandardMaterial;
  headLamps: THREE.MeshStandardMaterial[];
  tailLamps: THREE.MeshStandardMaterial[];
  glass: THREE.MeshStandardMaterial[];
};

/** Steering wheel centre and column axis (towards the driver) in car space. */
const WHEEL_CENTRE = new THREE.Vector3(0.413, 0.89, 0.51);
const WHEEL_AXIS = new THREE.Vector3(0, 0.338, -0.941).normalize();

/**
 * The model's steering wheel is merged into the dashboard meshes. Split the
 * mesh pieces that make up the wheel (rim halves, hub, spokes, buttons) into
 * their own meshes under a pivot on the steering column.
 */
function splitSteeringWheel(root: THREE.Object3D) {
  root.updateMatrixWorld(true);
  const toRoot = root.matrixWorld.clone().invert();
  const meshes: THREE.Mesh[] = [];
  root.traverse((o) => {
    const mesh = o as THREE.Mesh;
    if (mesh.isMesh && mesh.parent?.name === "int2" && mesh.geometry.index)
      meshes.push(mesh);
  });
  const column = new THREE.Object3D();
  column.position.copy(WHEEL_CENTRE);
  column.quaternion.setFromUnitVectors(new THREE.Vector3(0, 0, 1), WHEEL_AXIS);
  const spinner = new THREE.Object3D();
  spinner.name = "steering_wheel";
  column.add(spinner);
  root.add(column);
  root.updateMatrixWorld(true);
  const v = new THREE.Vector3();
  let found = false;
  for (const mesh of meshes) {
    const geometry = mesh.geometry.clone();
    mesh.geometry = geometry;
    const position = geometry.attributes.position as THREE.BufferAttribute;
    const index = geometry.index as THREE.BufferAttribute;
    const local = new THREE.Matrix4().multiplyMatrices(
      toRoot,
      mesh.matrixWorld,
    );
    // Connected pieces: union vertices that share a triangle or a position.
    const parent = Array.from({ length: position.count }, (_, i) => i);
    const find = (a: number): number => {
      let r = a;
      while (parent[r] !== r) r = parent[r] as number;
      while (parent[a] !== r) {
        const next = parent[a] as number;
        parent[a] = r;
        a = next;
      }
      return r;
    };
    const union = (a: number, b: number) => {
      parent[find(a)] = find(b);
    };
    const points: THREE.Vector3[] = [];
    const seen = new Map<string, number>();
    for (let i = 0; i < position.count; i++) {
      const p = v.fromBufferAttribute(position, i).applyMatrix4(local).clone();
      points.push(p);
      const key = `${p.x.toFixed(4)},${p.y.toFixed(4)},${p.z.toFixed(4)}`;
      const same = seen.get(key);
      if (same === undefined) seen.set(key, i);
      else union(i, same);
    }
    for (let t = 0; t < index.count; t += 3) {
      union(index.getX(t), index.getX(t + 1));
      union(index.getX(t), index.getX(t + 2));
    }
    const boxes = new Map<number, THREE.Box3>();
    points.forEach((p, i) => {
      const r = find(i);
      const box = boxes.get(r) ?? new THREE.Box3();
      box.expandByPoint(p);
      boxes.set(r, box);
    });
    const size = new THREE.Vector3();
    const centre = new THREE.Vector3();
    const isWheel = new Set<number>();
    for (const [r, box] of boxes) {
      box.getCenter(centre);
      box.getSize(size);
      if (
        centre.x > 0.2 &&
        centre.x < 0.62 &&
        centre.y > 0.73 &&
        centre.y < 1.06 &&
        centre.z > 0.38 &&
        centre.z < 0.64 &&
        Math.max(size.x, size.y, size.z) < 0.33
      )
        isWheel.add(r);
    }
    if (!isWheel.size) continue;
    const keep: number[] = [];
    const wheel: number[] = [];
    for (let t = 0; t < index.count; t += 3) {
      const target = isWheel.has(find(index.getX(t))) ? wheel : keep;
      target.push(index.getX(t), index.getX(t + 1), index.getX(t + 2));
    }
    geometry.setIndex(keep);
    const wheelGeometry = geometry.clone();
    wheelGeometry.setIndex(wheel);
    const part = new THREE.Mesh(wheelGeometry, mesh.material);
    part.name = `${mesh.name}_steering`;
    mesh.parent?.add(part);
    part.position.copy(mesh.position);
    part.quaternion.copy(mesh.quaternion);
    part.scale.copy(mesh.scale);
    part.updateMatrixWorld(true);
    spinner.attach(part);
    found = true;
  }
  return found ? spinner : undefined;
}

/** Re-hinges the two front wheels at their centres so they can steer. */
function hingeFrontWheels(root: THREE.Object3D) {
  root.updateMatrixWorld(true);
  const wheels: THREE.Object3D[] = [];
  root.traverse((o) => {
    if (
      /^wheel/i.test(o.name) &&
      !(o as THREE.Mesh).isMesh &&
      o.children.some((c) => (c as THREE.Mesh).isMesh)
    )
      wheels.push(o);
  });
  const hinges: THREE.Object3D[] = [];
  const centre = new THREE.Vector3();
  for (const wheel of wheels) {
    const box = new THREE.Box3().setFromObject(wheel);
    box.getCenter(centre);
    root.worldToLocal(centre);
    if (centre.z < 0.5) continue;
    const hinge = new THREE.Object3D();
    hinge.name = "front_wheel_hinge";
    root.add(hinge);
    hinge.position.copy(centre);
    hinge.updateMatrixWorld(true);
    hinge.attach(wheel);
    hinges.push(hinge);
  }
  return hinges;
}

/** Optional BMW Vision Neue Klasse, front +Z, centred, wheels on y = 0 (see scripts/assets/build-bmw.mjs). */
function GltfCar({
  paint,
  detailed,
  rig,
}: {
  paint: string;
  detailed: boolean;
  rig?: (rig: CarRig) => void;
}) {
  const gltf = useGLTF(detailed ? MODELS.car : MODELS.carLod);
  const { object, carRig } = useMemo(() => {
    const copy = gltf.scene.clone(true);
    const carRig: CarRig = {
      headLamps: [],
      tailLamps: [],
      glass: [],
      frontWheels: [],
    };
    const cloned = new Map<THREE.Material, THREE.Material>();
    copy.traverse((o) => {
      const mesh = o as THREE.Mesh;
      if (!mesh.isMesh) return;
      mesh.castShadow = detailed;
      const swap = (m: THREE.Material) => {
        const existing = cloned.get(m);
        if (existing) return existing;
        const mat = (m as THREE.MeshStandardMaterial).clone();
        if (mat.name === "primary") {
          mat.color.set(paint);
          mat.metalness = 0.55;
          mat.roughness = 0.28;
        }
        if (mat.name === "glass") {
          mat.color.set("#2a3338");
          mat.opacity = 0.62;
          carRig.glass.push(mat);
        }
        if (detailed && mat.name === "int2.2") carRig.screen = mat;
        if (/front_light/.test(mat.name)) carRig.headLamps.push(mat);
        if (/rear_light/.test(mat.name)) carRig.tailLamps.push(mat);
        // Parked cars are switched off.
        if (!detailed && /_light/.test(mat.name)) mat.emissiveIntensity = 0.04;
        cloned.set(m, mat);
        return mat;
      };
      mesh.material = Array.isArray(mesh.material)
        ? mesh.material.map(swap)
        : swap(mesh.material);
    });
    // Hinge the driver door (left front, +X) at its front edge.
    const door = copy.getObjectByName("door_lf_ok");
    if (door?.parent) {
      copy.updateMatrixWorld(true);
      const box = new THREE.Box3().setFromObject(door);
      const hinge = new THREE.Object3D();
      hinge.name = "door_hinge";
      copy.add(hinge);
      hinge.position.set(box.max.x - 0.05, 0, box.max.z - 0.05);
      hinge.updateMatrixWorld(true);
      hinge.attach(door);
      carRig.door = hinge;
    }
    if (detailed) {
      carRig.steeringWheel = splitSteeringWheel(copy);
      carRig.frontWheels = hingeFrontWheels(copy);
    }
    return { object: copy, carRig };
  }, [gltf.scene, paint, detailed]);
  useEffect(() => rig?.(carRig), [rig, carRig]);
  return <primitive object={object} />;
}

const hullBody = [
  [-2.3, 0.8, 0.84, 0.35, 0.72],
  [-2.05, 0.95, 0.95, 0.3, 0.9],
  [-0.65, 0.98, 0.96, 0.28, 1.0],
  [1.4, 0.97, 0.94, 0.3, 1.0],
  [2.2, 0.86, 0.9, 0.38, 0.86],
];
const hullGlass = [
  [-1.05, 0.92, 0.85, 0.95, 1.0],
  [-0.4, 0.94, 0.74, 0.99, 1.45],
  [0.9, 0.93, 0.74, 0.99, 1.44],
  [1.6, 0.86, 0.8, 0.97, 1.02],
];

function Hull({
  sections,
  color,
  material,
}: {
  sections: number[][];
  color?: string;
  material?: THREE.Material;
}) {
  const geometry = useMemo(() => {
    const points: number[] = [];
    const indices: number[] = [];
    for (const [i, section] of sections.entries()) {
      const [z = 0, w = 1, t = 1, b = 0, h = 1] = section;
      points.push(-w, b, z, -t, h, z, t, h, z, w, b, z);
      if (i === 0) continue;
      for (let k = 0; k < 4; k++) {
        const a = (i - 1) * 4 + k;
        const n = (i - 1) * 4 + ((k + 1) % 4);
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
    <mesh geometry={geometry} material={material} castShadow>
      {!material && (
        <meshStandardMaterial
          color={color}
          metalness={0.6}
          roughness={0.3}
          side={THREE.DoubleSide}
        />
      )}
    </mesh>
  );
}

/** Used when the optional car model is not installed. Front is +Z. */
function ProceduralCar({
  paint,
  detailed,
  rig,
}: {
  paint: string;
  detailed: boolean;
  rig?: (rig: CarRig) => void;
}) {
  const { glass, head, tail, screen } = useMemo(
    () => ({
      glass: new THREE.MeshStandardMaterial({
        color: "#0d1418",
        metalness: 0.5,
        roughness: 0.3,
        side: THREE.DoubleSide,
        transparent: true,
        opacity: 0.85,
        depthWrite: false,
      }),
      head: new THREE.MeshStandardMaterial({
        color: "#dfe8ee",
        emissive: "#eef5ff",
        emissiveIntensity: 0.04,
      }),
      tail: new THREE.MeshStandardMaterial({
        color: "#5a0d0d",
        emissive: "#ff2a1a",
        emissiveIntensity: 0.04,
      }),
      screen: new THREE.MeshStandardMaterial({ color: "#05080a" }),
    }),
    [],
  );
  useEffect(
    () => () => {
      for (const material of [glass, head, tail, screen]) material.dispose();
    },
    [glass, head, tail, screen],
  );
  useEffect(
    () =>
      rig?.({
        glass: [glass],
        headLamps: [head],
        tailLamps: [tail],
        frontWheels: [],
        screen: detailed ? screen : undefined,
      }),
    [rig, detailed, glass, head, tail, screen],
  );
  return (
    <group>
      <Hull sections={hullBody} color={paint} />
      <Hull sections={hullGlass} material={glass} />
      {[-0.6, 0.6].flatMap((x) => [
        <mesh key={`head${x}`} position={[x, 0.7, 2.2]} material={head}>
          <boxGeometry args={[0.36, 0.08, 0.06]} />
        </mesh>,
        <mesh key={`tail${x}`} position={[x, 0.62, -2.3]} material={tail}>
          <boxGeometry args={[0.36, 0.08, 0.06]} />
        </mesh>,
      ])}
      {detailed && (
        <>
          <mesh position={[0, 0.97, 0.95]}>
            <boxGeometry args={[1.5, 0.1, 0.9]} />
            <meshStandardMaterial color="#15191c" roughness={0.9} />
          </mesh>
          <mesh
            position={[0.02, 1.12, 0.62]}
            rotation-y={Math.PI}
            material={screen}
          >
            <planeGeometry args={[0.4, 0.2]} />
          </mesh>
        </>
      )}
      {[-1, 1].flatMap((side) =>
        [-1.38, 1.42].map((z) => (
          <mesh
            key={`${side}${z}`}
            position={[side * 0.9, 0.36, z]}
            rotation-z={Math.PI / 2}
          >
            <cylinderGeometry args={[0.36, 0.36, 0.26, 20]} />
            <meshStandardMaterial color="#121416" roughness={0.9} />
          </mesh>
        )),
      )}
    </group>
  );
}

export function CarBody({
  paint,
  detailed = false,
  rig,
}: {
  paint: string;
  detailed?: boolean;
  rig?: (rig: CarRig) => void;
}) {
  return (
    <WithFallback
      fallback={<ProceduralCar paint={paint} detailed={detailed} rig={rig} />}
    >
      <GltfCar paint={paint} detailed={detailed} rig={rig} />
    </WithFallback>
  );
}
