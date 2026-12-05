import assert from "node:assert/strict";
import { mkdir, readFile, stat } from "node:fs/promises";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { dirname, join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";

const repo = fileURLToPath(new URL("../../", import.meta.url));
const models = join(repo, "apps/web/public/models");
const webRequire = createRequire(join(repo, "apps/web/package.json"));
const three = resolve(dirname(webRequire.resolve("three")), "..");
const screenshots = resolve(
  process.argv[2] ?? join(repo, ".cache/assets/screenshots"),
);
const specs = [
  {
    name: "lena",
    budget: 5_000_000,
    height: [1.65, 1.72],
    clips: ["idle", "walk", "run", "phone", "sit"],
  },
  {
    name: "stranger",
    budget: 5_000_000,
    height: [1.78, 1.85],
    clips: ["idle", "walk", "run"],
  },
  { name: "car", budget: 4_000_000, height: [1, 1.5], clips: [] },
];
const html = `<!doctype html>
<meta charset="utf-8">
<link rel="icon" href="data:,">
<style>html, body { margin: 0; overflow: hidden; } canvas { display: block; }</style>
<script type="importmap">
{"imports":{"three":"/three/build/three.module.js","three/addons/":"/three/examples/jsm/"}}
</script>`;

const server = createServer(async (request, response) => {
  try {
    const { pathname } = new URL(request.url, "http://localhost");
    if (pathname === "/") {
      response.writeHead(200, { "Content-Type": "text/html" }).end(html);
      return;
    }
    const model = specs.find(({ name }) => pathname === `/${name}.glb`);
    const moduleFile = resolve(three, pathname.slice("/three/".length));
    if (model) {
      const bytes = await readFile(join(models, `${model.name}.glb`));
      response
        .writeHead(200, { "Content-Type": "model/gltf-binary" })
        .end(bytes);
    } else if (
      pathname.startsWith("/three/") &&
      moduleFile.startsWith(three + sep) &&
      moduleFile.endsWith(".js")
    ) {
      const code = await readFile(moduleFile);
      response.writeHead(200, { "Content-Type": "text/javascript" }).end(code);
    } else {
      response.writeHead(404).end();
    }
  } catch (error) {
    response.writeHead(500).end(error.message);
  }
});

const inspection = async (spec) => {
  const THREE = await import("three");
  const { GLTFLoader } = await import("three/addons/loaders/GLTFLoader.js");
  const { MeshoptDecoder } = await import(
    "three/addons/libs/meshopt_decoder.module.js"
  );
  const { RoomEnvironment } = await import(
    "three/addons/environments/RoomEnvironment.js"
  );
  const { name, height, clips } = spec;
  function expect(condition, message) {
    if (!condition) throw new Error(`${name}: ${message}`);
  }
  function boundsOf(object) {
    object.updateMatrixWorld(true);
    return new THREE.Box3().setFromObject(object, true);
  }
  function finitePose(bones) {
    return bones.every((bone) =>
      bone.matrixWorld.elements.every(Number.isFinite),
    );
  }
  function frontOfAvatar(model) {
    const head = model.getObjectByName("Bip01_Head");
    const eye = model.getObjectByName("Bip01_REye");
    return (
      eye.getWorldPosition(new THREE.Vector3()).z -
      head.getWorldPosition(new THREE.Vector3()).z
    );
  }

  const loader = new GLTFLoader().setMeshoptDecoder(MeshoptDecoder);
  const gltf = await loader.loadAsync(`/${name}.glb`);
  const model = gltf.scene;
  const { parser, animations } = gltf;
  const json = parser.json;
  expect(
    !json.extensionsUsed?.includes("KHR_draco_mesh_compression"),
    "unexpected Draco geometry",
  );
  const bindBounds = boundsOf(model);
  const size = bindBounds.getSize(new THREE.Vector3());
  expect(
    Math.abs(bindBounds.min.y) < 0.003,
    `bind pose floor is at ${bindBounds.min.y}`,
  );
  expect(
    size.y >= height[0] && size.y <= height[1],
    `height ${size.y} m is out of range`,
  );
  expect(model.position.length() === 0, "scene origin is offset");

  const skinned = [];
  const allMaterials = new Set();
  let triangles = 0;
  model.traverse((object) => {
    if (object.isSkinnedMesh) skinned.push(object);
    if (!object.isMesh) return;
    for (const material of [object.material].flat()) allMaterials.add(material);
    const geometry = object.geometry;
    triangles +=
      (geometry.index?.count ?? geometry.attributes.position.count) / 3;
  });
  expect(
    Number.isInteger(triangles) && triangles > 0,
    "invalid triangle count",
  );
  expect(
    JSON.stringify(animations.map((clip) => clip.name).sort()) ===
      JSON.stringify([...clips].sort()),
    "clip names differ",
  );
  const variants =
    json.extensions?.KHR_materials_variants?.variants.map((v) => v.name) ?? [];
  const variantMaterials = new Set();
  const clipStats = [];
  let renderFloor = bindBounds.min.y;

  if (name === "car") {
    expect(
      size.z >= 4.3 && size.z <= 4.8 && size.z > size.x,
      `invalid car size ${size.toArray()}`,
    );
    const front = boundsOf(model.getObjectByName("BodyHeadlights")).getCenter(
      new THREE.Vector3(),
    );
    const rear = boundsOf(
      model.getObjectByName("BodyTurnsignalsRear"),
    ).getCenter(new THREE.Vector3());
    expect(front.z > rear.z && front.z > 0, "headlights must face +Z");
    for (const wheel of [
      "WheelFrontL",
      "WheelFrontR",
      "WheelRearL",
      "WheelRearR",
    ]) {
      expect(
        Math.abs(boundsOf(model.getObjectByName(wheel)).min.y) < 0.01,
        `${wheel} is off the floor`,
      );
    }
    expect(
      variants.join(", ") === "Carmine Candy, Pearly Swirly, Torched Graphite",
      "car variant names differ",
    );
    const mapped = new Set();
    for (const mesh of json.meshes) {
      for (const primitive of mesh.primitives) {
        for (const mapping of primitive.extensions?.KHR_materials_variants
          ?.mappings ?? []) {
          for (const variant of mapping.variants) mapped.add(variant);
          variantMaterials.add(
            await parser.getDependency("material", mapping.material),
          );
        }
      }
    }
    expect(
      variants.every((_, index) => mapped.has(index)),
      "missing variant material mappings",
    );
  } else {
    expect(
      skinned.length > 0 &&
        json.meshes.every((mesh) =>
          mesh.primitives.every((primitive) => !primitive.targets),
        ),
      "missing skin or unexpected morph targets",
    );
    const bones = [...new Set(skinned.flatMap((mesh) => mesh.skeleton.bones))];
    const hip = model.getObjectByName("Bip01");
    expect(hip && frontOfAvatar(model) > 0.03, "bind pose must face +Z");
    expect(
      [...allMaterials].every(
        (material) =>
          material.isMeshStandardMaterial &&
          material.metalness === 0 &&
          material.roughness >= 0.6 &&
          material.roughness <= 0.8,
      ),
      "invalid avatar PBR materials",
    );
    const cutout = [...allMaterials].find((material) =>
      material.name.endsWith("_opacity"),
    );
    expect(
      cutout?.alphaTest > 0 && cutout.side === THREE.DoubleSide && cutout.map,
      "missing hair cutout",
    );
    const alphaCanvas = document.createElement("canvas");
    alphaCanvas.width = cutout.map.image.width;
    alphaCanvas.height = cutout.map.image.height;
    const alphaContext = alphaCanvas.getContext("2d");
    alphaContext.drawImage(cutout.map.image, 0, 0);
    const pixels = alphaContext.getImageData(
      0,
      0,
      alphaCanvas.width,
      alphaCanvas.height,
    ).data;
    const alpha = pixels.filter((_, i) => i % 4 === 3);
    expect(
      alpha.includes(0) && alpha.includes(255),
      "hair map lacks both transparent and opaque pixels",
    );
    expect(
      [...allMaterials].filter((material) => material.normalMap && material.map)
        .length === 2,
      "missing body/head maps",
    );

    const mixer = new THREE.AnimationMixer(model);
    for (const clip of animations) {
      expect(
        clip.duration > 0.5 &&
          clip.tracks.every(
            (track) =>
              track.values.every(Number.isFinite) &&
              track.times.every(Number.isFinite),
          ),
        `invalid ${clip.name} tracks`,
      );
      const action = mixer.clipAction(clip).reset().play();
      mixer.update(0);
      model.updateMatrixWorld(true);
      const initial = bones.map((bone) => bone.matrixWorld.clone());
      const hipStart = hip.position.clone();
      expect(finitePose(bones), `${clip.name} has a non-finite initial pose`);
      if (clip.name === "idle")
        expect(frontOfAvatar(model) > 0.03, "idle pose must face +Z");
      let moved = false;
      for (let frame = 0; frame < 30; frame++) {
        mixer.update(1 / 60);
        model.updateMatrixWorld(true);
        expect(
          finitePose(bones),
          `${clip.name} has a non-finite animated pose`,
        );
        moved ||= bones.some((bone, i) =>
          bone.matrixWorld.elements.some(
            (value, j) => Math.abs(value - initial[i].elements[j]) > 0.0001,
          ),
        );
        expect(
          Math.hypot(hip.position.x - hipStart.x, hip.position.z - hipStart.z) <
            0.0001,
          `${clip.name} has horizontal root motion`,
        );
      }
      expect(moved, `${clip.name} does not animate the skin's bones`);
      const posed = boundsOf(model);
      expect(
        Number.isFinite(posed.min.y) &&
          posed.getSize(new THREE.Vector3()).length() < 3,
        `${clip.name} produces invalid skinned bounds`,
      );
      clipStats.push({
        name: clip.name,
        seconds: clip.duration,
        floorAtHalfSecond: posed.min.y,
      });
      action.stop();
    }

    const walk = animations.find((clip) => clip.name === "walk");
    mixer.clipAction(walk).reset().play();
    mixer.update(walk.duration / 2);
    renderFloor = boundsOf(model).min.y;
    expect(
      Math.abs(renderFloor) < 0.06,
      `walk screenshot's feet are off the floor by ${renderFloor} m`,
    );
  }

  const images = await Promise.all(
    json.images.map(async (image, i) => {
      // All textures are in use. GLTFLoader indexes texture definitions separately
      // from images because the same image can have multiple samplers.
      const textureIndex = json.textures.findIndex(
        (texture) =>
          (texture.extensions?.EXT_texture_webp?.source ?? texture.source) ===
          i,
      );
      expect(
        textureIndex >= 0 &&
          (image.mimeType === "image/webp" || image.mimeType === "image/jpeg"),
        `invalid image ${i} format`,
      );
      const texture = await parser.getDependency("texture", textureIndex);
      const { width, height: imageHeight } = texture.image;
      expect(
        width > 0 && imageHeight > 0 && width <= 1024 && imageHeight <= 1024,
        `invalid image ${i} size`,
      );
      return {
        name: image.name ?? `image ${i}`,
        mime: image.mimeType,
        width,
        height: imageHeight,
      };
    }),
  );
  const materials = [...new Set([...allMaterials, ...variantMaterials])].map(
    (material) => ({
      name: material.name || "(unnamed)",
      type: material.type,
      maps: Object.fromEntries(
        Object.entries(material)
          .filter(([, value]) => value?.isTexture)
          .map(([key, texture]) => [
            key,
            texture.name || `${texture.image.width}×${texture.image.height}`,
          ]),
      ),
    }),
  );

  const renderScene = new THREE.Scene();
  renderScene.background = new THREE.Color(0x252932);
  const renderer = new THREE.WebGLRenderer({
    antialias: true,
    preserveDrawingBuffer: true,
  });
  renderer.setSize(900, 760);
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.15;
  renderer.shadowMap.enabled = true;
  document.body.replaceChildren(renderer.domElement);
  const pmrem = new THREE.PMREMGenerator(renderer);
  const room = new RoomEnvironment();
  renderScene.environment = pmrem.fromScene(room, 0.04).texture;
  renderScene.environmentIntensity = 0.75;
  room.dispose();
  pmrem.dispose();

  const target = new THREE.Vector3(0, name === "car" ? 0.52 : size.y * 0.48, 0);
  const frame = name === "car" ? 3.75 : 2.03;
  const aspect = 900 / 760;
  const camera = new THREE.OrthographicCamera(
    (-frame * aspect) / 2,
    (frame * aspect) / 2,
    frame / 2,
    -frame / 2,
    0.05,
    40,
  );
  if (name === "car") camera.position.set(6, 3.25, 7.3);
  else camera.position.set(1.65, 1.36, 4.2);
  camera.lookAt(target);

  const floor = new THREE.Mesh(
    new THREE.PlaneGeometry(200, 200),
    new THREE.MeshStandardMaterial({ color: 0x383c44, roughness: 0.9 }),
  );
  floor.rotation.x = -Math.PI / 2;
  floor.position.y = -0.003;
  floor.receiveShadow = true;
  const light = new THREE.DirectionalLight(0xfff1de, 2.15);
  light.position.set(-3, 5, 4);
  light.castShadow = true;
  light.shadow.mapSize.set(2048, 2048);
  light.shadow.normalBias = 0.018;
  model.traverse((object) => {
    if (object.isMesh) object.castShadow = true;
  });
  renderScene.add(model, floor, light);
  renderer.render(renderScene, camera);

  return {
    triangles,
    bounds: {
      min: bindBounds.min.toArray(),
      max: bindBounds.max.toArray(),
      size: size.toArray(),
    },
    renderFloor,
    clips: clipStats,
    variants,
    materials,
    images,
    extensions: json.extensionsUsed ?? [],
  };
};

await mkdir(screenshots, { recursive: true });
const inputs = await Promise.all(
  specs.map(async (spec) => ({
    ...spec,
    bytes: (await stat(join(models, `${spec.name}.glb`))).size,
  })),
);
assert(
  inputs.reduce((total, { bytes }) => total + bytes, 0) <= 14_000_000,
  "Combined model budget exceeded",
);
await new Promise((ready) => server.listen(0, "127.0.0.1", ready));
let browser;
try {
  browser = await chromium.launch({
    executablePath: "/usr/bin/chromium",
    args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader"],
  });
  for (const spec of inputs) {
    assert(spec.bytes <= spec.budget, `${spec.name} exceeds its model budget`);
    const page = await browser.newPage({
      viewport: { width: 900, height: 760 },
    });
    const errors = [];
    page.on("pageerror", (error) => errors.push(error.message));
    page.on("console", (message) => {
      if (message.type() === "error" || /PropertyBinding/.test(message.text()))
        errors.push(message.text());
    });
    await page.goto(`http://127.0.0.1:${server.address().port}/`);
    const stats = await page.evaluate(inspection, spec);
    assert.deepEqual(errors, [], "Chromium errors");
    const screenshot = join(screenshots, `${spec.name}.png`);
    await page.screenshot({ path: screenshot });
    console.log(
      JSON.stringify(
        { file: `${spec.name}.glb`, bytes: spec.bytes, screenshot, ...stats },
        null,
        2,
      ),
    );
    await page.close();
  }
} finally {
  await browser?.close();
  server.close();
}
