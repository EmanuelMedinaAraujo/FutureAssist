import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { createWriteStream } from "node:fs";
import {
  access,
  chmod,
  mkdir,
  mkdtemp,
  readFile,
  rename,
  rm,
  writeFile,
} from "node:fs/promises";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const exec = promisify(execFile);
const repo = fileURLToPath(new URL("../../", import.meta.url));
const cache = join(repo, ".cache/assets");
const output = join(repo, "apps/web/public/models");
const tools = join(cache, "tools");
const requireTool = createRequire(join(tools, "package.json"));
const converter = join(tools, "FBX2glTF");

const rocketbox =
  "microsoft/Microsoft-Rocketbox/0943055db6ec570bcef9f2c8b41c9e5467c808f9";
const khronos =
  "KhronosGroup/glTF-Sample-Assets/e124e8d8d7330a5372bc2b4d00d39a4a9d7997ea";
const assets = [
  {
    name: "lena",
    avatar: "Female_Adult_07",
    atlas: "f007",
    height: 1.69,
    clips: [
      ["idle", "static", "f_idle_neutral_01"],
      ["walk", "xy", "f_walk_neutral"],
      ["run", "xy", "f_run_neutral_01"],
      ["phone", "xyz", "f_cell_phone_talk_01"],
      ["sit", "static", "f_sit_chair_idle_neutral_01"],
    ],
  },
  {
    name: "stranger",
    avatar: "Male_Adult_07",
    atlas: "m013",
    height: 1.82,
    clips: [
      ["idle", "static", "m_idle_neutral_01"],
      ["walk", "xy", "m_walk_neutral"],
      ["run", "xy", "m_run_neutral_01"],
    ],
  },
];
const toolPackages = [
  "@gltf-transform/core@4.5.1",
  "@gltf-transform/extensions@4.5.1",
  "@gltf-transform/functions@4.5.1",
  "meshoptimizer@1.2.0",
  "sharp@0.34.5",
];

async function download(destination, url) {
  if (
    await access(destination).then(
      () => true,
      () => false,
    )
  )
    return destination;
  await mkdir(dirname(destination), { recursive: true });
  const temp = `${destination}.${process.pid}.part`;
  try {
    const response = await fetch(url);
    if (!response.ok) throw new Error(`${url}: HTTP ${response.status}`);
    await pipeline(Readable.fromWeb(response.body), createWriteStream(temp));
    await rename(temp, destination);
    return destination;
  } finally {
    await rm(temp, { force: true });
  }
}

function source(label, revision, path) {
  return download(
    join(cache, label, path),
    `https://raw.githubusercontent.com/${revision}/${path}`,
  );
}

async function prepareTools() {
  assert(
    process.platform === "linux" && process.arch === "x64",
    "The pinned FBX2glTF build requires Linux x64",
  );
  const release =
    "https://github.com/facebookincubator/FBX2glTF/releases/download/v0.9.7";
  await Promise.all([
    download(converter, `${release}/FBX2glTF-linux-x64`).then(async () => {
      const checksum = createHash("sha256")
        .update(await readFile(converter))
        .digest("hex");
      assert.equal(
        checksum,
        "b38210352fdd29d50ba53a6514c3ff05ccbb5d1e0a6442db7a49834bf34a3145",
        "FBX2glTF checksum",
      );
      await chmod(converter, 0o755);
    }),
    access(join(tools, "node_modules/sharp/package.json")).catch(async () => {
      await exec(
        "npm",
        [
          "install",
          "--prefix",
          tools,
          "--no-audit",
          "--no-fund",
          "--save-exact",
          ...toolPackages,
        ],
        {
          env: { ...process.env, SHARP_IGNORE_GLOBAL_LIBVIPS: "1" },
        },
      );
    }),
  ]);
}

await mkdir(tools, { recursive: true });
await prepareTools();
const { NodeIO } = requireTool("@gltf-transform/core");
const { ALL_EXTENSIONS, EXTTextureWebP } = requireTool(
  "@gltf-transform/extensions",
);
const {
  dedup,
  getBounds,
  listTextureSlots,
  meshopt,
  prune,
  resample,
  textureCompress,
} = requireTool("@gltf-transform/functions");
const { MeshoptEncoder } = requireTool("meshoptimizer");
const sharp = requireTool("sharp");
await MeshoptEncoder.ready;
const io = new NodeIO()
  .registerExtensions(ALL_EXTENSIONS)
  .registerDependencies({ "meshopt.encoder": MeshoptEncoder });

const working = await mkdtemp(join(cache, "build-"));
async function convertFbx(sourceFile, name) {
  const destination = join(working, `${name}.glb`);
  await exec(converter, [
    "--input",
    sourceFile,
    "--output",
    destination,
    "--binary",
    "--anim-framerate",
    "bake30",
    "--no-flip-u",
    "--flip-v",
  ]);
  return io.read(destination);
}

// These Rocketbox atlases are uncompressed bottom-up BGR(A) Targas.
// The opacity atlas carries the hair and eyelash color and cutout in one file.
async function encodeAtlas(filename, channels) {
  const tga = await readFile(filename);
  const width = tga.readUInt16LE(12);
  const height = tga.readUInt16LE(14);
  assert(
    tga[0] === 0 &&
      tga[1] === 0 &&
      tga[2] === 2 &&
      tga[16] === channels * 8 &&
      (tga[17] & 0x30) === 0 &&
      tga.length >= 18 + width * height * channels,
    `Unexpected Rocketbox Targa format in ${filename}`,
  );
  const pixels = Buffer.allocUnsafe(width * height * channels);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const src = 18 + ((height - 1 - y) * width + x) * channels;
      const dst = (y * width + x) * channels;
      pixels[dst] = tga[src + 2];
      pixels[dst + 1] = tga[src + 1];
      pixels[dst + 2] = tga[src];
      if (channels === 4) pixels[dst + 3] = tga[src + 3];
    }
  }
  return sharp(pixels, { raw: { width, height, channels } })
    .resize(1024, 1024, { fit: "inside", withoutEnlargement: true })
    .webp({ quality: 90, alphaQuality: 100 })
    .toBuffer();
}

function attachClip(doc, sourceDoc, clipName) {
  const root = doc.getRoot();
  const joints = new Map(
    root
      .listSkins()
      .flatMap((skin) => skin.listJoints())
      .map((joint) => [joint.getName(), joint]),
  );
  // The male skin starts at Pelvis, but the animated Bip01 parent drives it.
  const hip = root.listNodes().find((node) => node.getName() === "Bip01");
  assert(hip, "Missing avatar Bip01 root");
  joints.set(hip.getName(), hip);
  const [take] = sourceDoc.getRoot().listAnimations();
  assert(take, `Missing animation take for ${clipName}`);
  const animation = doc.createAnimation(clipName);
  const buffer = root.listBuffers()[0];
  const timeAccessors = new Map();
  const animatedRotations = new Set();

  function appendTrack(joint, path, input, output) {
    const sampler = doc
      .createAnimationSampler()
      .setInput(input)
      .setOutput(output)
      .setInterpolation("LINEAR");
    animation
      .addSampler(sampler)
      .addChannel(
        doc
          .createAnimationChannel()
          .setSampler(sampler)
          .setTargetNode(joint)
          .setTargetPath(path),
      );
  }

  for (const track of take.listChannels()) {
    const name = track.getTargetNode().getName();
    const joint = joints.get(name);
    if (!joint) continue;
    const path = track.getTargetPath();
    if (path !== "translation" && path !== "rotation") continue;

    const sampler = track.getSampler();
    const value = sampler.getOutput();
    const values = new Float32Array(value.getArray());
    if (path === "translation") {
      const bind = joint.getTranslation();
      const first = values.slice(0, 3);
      for (let i = 0; i < values.length; i += 3) {
        if (name === "Bip01") {
          // Remove horizontal trajectory while retaining vertical hip motion and seated height.
          values[i] = bind[0];
          values[i + 2] = bind[2];
        } else {
          // Preserve the avatar's proportions and the take's local offsets.
          for (let axis = 0; axis < 3; axis++) {
            values[i + axis] += bind[axis] - first[axis];
          }
        }
      }
      if (
        name !== "Bip01" &&
        values.every((v, i) => Math.abs(v - bind[i % 3]) < 0.00005)
      ) {
        continue;
      }
    } else {
      animatedRotations.add(name);
    }

    const times = sampler.getInput();
    if (!timeAccessors.has(times)) {
      timeAccessors.set(
        times,
        doc
          .createAccessor()
          .setType("SCALAR")
          .setArray(new Float32Array(times.getArray()))
          .setBuffer(buffer),
      );
    }
    appendTrack(
      joint,
      path,
      timeAccessors.get(times),
      doc
        .createAccessor()
        .setType(value.getType())
        .setArray(values)
        .setBuffer(buffer),
    );
  }

  // FBX2glTF holds constant rotations in the source nodes instead of the take.
  const start = doc
    .createAccessor()
    .setType("SCALAR")
    .setArray(new Float32Array([0]))
    .setBuffer(buffer);
  for (const node of sourceDoc.getRoot().listNodes()) {
    const name = node.getName();
    const joint = joints.get(name);
    if (!joint || animatedRotations.has(name)) continue;
    appendTrack(
      joint,
      "rotation",
      start,
      doc
        .createAccessor()
        .setType("VEC4")
        .setArray(new Float32Array(node.getRotation()))
        .setBuffer(buffer),
    );
  }
  assert(animatedRotations.size > 0, `Missing animated joints in ${clipName}`);
}

async function buildAvatar({ name, avatar, atlas, height, clips }) {
  const base = `Assets/Avatars/Adults/${avatar}`;
  const [doc, takes, files] = await Promise.all([
    source("rocketbox", rocketbox, `${base}/Export/${avatar}.fbx`).then((fbx) =>
      convertFbx(fbx, avatar),
    ),
    Promise.all(
      clips.map(async ([clip, kind, take]) => {
        const fbx = await source(
          "rocketbox",
          rocketbox,
          `Assets/Animations/all_animations_max_motextr_${kind}/${take}.max.fbx`,
        );
        return [clip, await convertFbx(fbx, take)];
      }),
    ),
    Promise.all(
      [
        "body_color",
        "body_normal",
        "head_color",
        "head_normal",
        "opacity_color",
      ].map(async (slot) => [
        slot,
        await source(
          "rocketbox",
          rocketbox,
          `${base}/Textures/${atlas}_${slot}.tga`,
        ),
      ]),
    ),
  ]);
  const encoded = await Promise.all(
    files.map(async ([slot, file]) => [
      slot,
      await encodeAtlas(file, slot === "opacity_color" ? 4 : 3),
    ]),
  );
  const textures = Object.fromEntries(
    encoded.map(([slot, image]) => [
      slot,
      doc
        .createTexture(`${atlas}_${slot}`)
        .setMimeType("image/webp")
        .setImage(image),
    ]),
  );

  const root = doc.getRoot();
  for (const material of root.listMaterials()) {
    const slot = material.getName().slice(atlas.length + 1);
    assert(
      ["body", "head", "opacity"].includes(slot),
      `Unexpected material ${material.getName()}`,
    );
    material
      .setBaseColorTexture(textures[`${slot}_color`])
      .setMetallicFactor(0)
      .setRoughnessFactor(0.72)
      .setExtras({});
    if (slot === "opacity") {
      material.setAlphaMode("MASK").setAlphaCutoff(0.45).setDoubleSided(true);
    } else {
      material.setNormalTexture(textures[`${slot}_normal`]);
    }
  }
  doc.createExtension(EXTTextureWebP).setRequired(true);

  // FBX2glTF maps the avatar to metres, Y-up, +Z forward. Keep the rig origin
  // on the character's centerline and scale/ground the bind pose as a unit.
  const scene = root.getDefaultScene().setName(name);
  const [rig] = scene.listChildren();
  const bounds = getBounds(scene);
  const scale = height / (bounds.max[1] - bounds.min[1]);
  rig
    .setScale([scale, scale, scale])
    .setTranslation([0, -bounds.min[1] * scale, 0]);

  for (const [clipName, take] of takes) attachClip(doc, take, clipName);
  await doc.transform(resample(), dedup(), prune({ keepSolidTextures: true }));
  return io.writeBinary(doc);
}

async function buildCar() {
  const doc = await io.read(
    await source(
      "khronos",
      khronos,
      "Models/CarConcept/glTF-Binary/CarConcept.glb",
    ),
  );
  const root = doc.getRoot();
  const materials = root.listMaterials();
  const plate = materials.find((material) => material.getName() === "License");
  const tire = materials.find((material) => material.getName() === "Tireside");
  const logo = plate.getBaseColorTexture();
  const tireLogo = tire.getBaseColorTexture();
  assert(logo && tireLogo, "Missing Car Concept logo textures");
  plate.setBaseColorTexture(null).setBaseColorFactor([0.025, 0.025, 0.025, 1]);
  tire.setBaseColorTexture(null).setBaseColorFactor([0.012, 0.012, 0.012, 1]);
  for (const material of materials) {
    if (material.getEmissiveTexture() === logo) {
      material.setEmissiveTexture(null).setEmissiveFactor([0, 0, 0]);
    }
  }

  const scene = root.getDefaultScene().setName("car");
  const { min, max } = getBounds(scene);
  const pivot = doc
    .createNode("Car")
    .setTranslation([-(min[0] + max[0]) / 2, -min[1], -(min[2] + max[2]) / 2]);
  for (const node of scene.listChildren()) pivot.addChild(node);
  scene.addChild(pivot);

  await doc.transform(prune({ keepSolidTextures: true }));
  root.listTextures().forEach((texture, i) => {
    texture.setName(`${listTextureSlots(texture).join("+")}-${i + 1}`);
  });
  await doc.transform(
    textureCompress({
      encoder: sharp,
      targetFormat: "webp",
      resize: [1024, 1024],
      quality: 90,
    }),
    meshopt({ encoder: MeshoptEncoder, level: "medium" }),
  );
  return io.writeBinary(doc);
}

try {
  const builds = await Promise.all([
    ...assets.map(async (asset) => [
      asset.name,
      await buildAvatar(asset),
      5_000_000,
    ]),
    buildCar().then((bytes) => ["car", bytes, 4_000_000]),
  ]);
  assert(
    builds.reduce((sum, [, bytes]) => sum + bytes.length, 0) <= 14_000_000,
  );
  for (const [name, bytes, limit] of builds) {
    assert(
      bytes.length <= limit,
      `${name}.glb exceeds its ${limit}-byte budget`,
    );
  }
  await mkdir(output, { recursive: true });
  for (const [name, bytes] of builds) {
    await writeFile(join(output, `${name}.glb`), bytes);
    console.log(`${name}.glb: ${bytes.length.toLocaleString("en")} bytes`);
  }
} finally {
  await rm(working, { recursive: true, force: true });
}
