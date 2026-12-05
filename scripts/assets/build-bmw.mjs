// Downloads the BMW model from Sketchfab and builds the game's car assets.
// Usage: SKETCHFAB_API_TOKEN=… node scripts/assets/build-bmw.mjs
// (run `pnpm assets:models` once first so the glTF tools are installed).
import assert from "node:assert/strict";
import { access, mkdir, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const repo = fileURLToPath(new URL("../../", import.meta.url));
const cache = join(repo, ".cache/assets/sketchfab");
const output = join(repo, "apps/web/public/models");
const requireTool = createRequire(
  join(repo, ".cache/assets/tools/package.json"),
);

const { NodeIO } = requireTool("@gltf-transform/core");
const { ALL_EXTENSIONS } = requireTool("@gltf-transform/extensions");
const { dedup, getBounds, meshopt, prune, simplify, textureCompress, weld } =
  requireTool("@gltf-transform/functions");
const { MeshoptEncoder, MeshoptSimplifier } = requireTool("meshoptimizer");
const sharp = requireTool("sharp");
await MeshoptEncoder.ready;
await MeshoptSimplifier.ready;
const io = new NodeIO()
  .registerExtensions(ALL_EXTENSIONS)
  .registerDependencies({ "meshopt.encoder": MeshoptEncoder });

const models = {
  // "BMW Vision Neue Klasse" by koelkastasbers, Sketchfab Free Standard licence.
  neueKlasse: "1c95afb9d4544d70a75b764f965c1b5f",
};

async function fetchModel(uid) {
  const file = join(cache, `${uid}.glb`);
  if (
    await access(file).then(
      () => true,
      () => false,
    )
  )
    return file;
  const token = process.env.SKETCHFAB_API_TOKEN;
  assert(token, "Set SKETCHFAB_API_TOKEN to download the BMW models");
  const info = await fetch(
    `https://api.sketchfab.com/v3/models/${uid}/download`,
    {
      headers: { Authorization: `Token ${token}` },
    },
  );
  assert(info.ok, `Sketchfab download info for ${uid}: HTTP ${info.status}`);
  const { glb } = await info.json();
  const bytes = await fetch(glb.url);
  assert(bytes.ok, `Sketchfab download for ${uid}: HTTP ${bytes.status}`);
  await mkdir(cache, { recursive: true });
  await writeFile(file, Buffer.from(await bytes.arrayBuffer()));
  return file;
}

/** Wraps the scene so the car is centred, wheels on y = 0, front facing +Z. */
function normalise(doc, { flip, length }) {
  const scene =
    doc.getRoot().getDefaultScene() ?? doc.getRoot().listScenes()[0];
  const pivot = doc.createNode("Car");
  for (const node of scene.listChildren()) pivot.addChild(node);
  scene.addChild(pivot);
  if (flip) pivot.setRotation([0, 1, 0, 0]);
  let { min, max } = getBounds(scene);
  const scale = length ? length / (max[2] - min[2]) : 1;
  pivot.setScale([scale, scale, scale]);
  ({ min, max } = getBounds(scene));
  const offset = [-(min[0] + max[0]) / 2, -min[1], -(min[2] + max[2]) / 2];
  const t = pivot.getTranslation();
  pivot.setTranslation([t[0] + offset[0], t[1] + offset[1], t[2] + offset[2]]);
  return getBounds(scene);
}

function dropNodes(doc, pattern) {
  for (const node of doc.getRoot().listNodes())
    if (pattern.test(node.getName())) node.dispose();
}

function triangles(doc) {
  let n = 0;
  for (const mesh of doc.getRoot().listMeshes())
    for (const p of mesh.listPrimitives())
      n +=
        (p.getIndices()?.getCount() ?? p.getAttribute("POSITION").getCount()) /
        3;
  return Math.round(n);
}

async function build(
  uid,
  { name, flip, length, lod, keepInterior, maxTexture },
) {
  const doc = await io.read(await fetchModel(uid));
  // GTA-style "_vlo" meshes are far-distance duplicates of the body.
  dropNodes(doc, /_vlo/i);
  for (const mesh of doc.getRoot().listMeshes())
    for (const p of mesh.listPrimitives())
      if (/_vlo/i.test(p.getMaterial()?.getName() ?? "")) p.dispose();
  if (!keepInterior) dropNodes(doc, /^(int1|int2)$|interior|seat|steer/i);
  const bounds = normalise(doc, { flip, length });
  await doc.transform(dedup(), prune(), weld());
  if (lod)
    await doc.transform(
      simplify({ simplifier: MeshoptSimplifier, ratio: lod, error: 0.004 }),
    );
  await doc.transform(
    prune(),
    textureCompress({
      encoder: sharp,
      targetFormat: "webp",
      resize: [maxTexture, maxTexture],
      quality: 85,
    }),
    meshopt({ encoder: MeshoptEncoder, level: "medium" }),
  );
  const bytes = await io.writeBinary(doc);
  await writeFile(join(output, `${name}.glb`), bytes);
  console.log(
    `${name}.glb: ${(bytes.length / 1e6).toFixed(2)} MB, ${triangles(doc).toLocaleString("en")} triangles, ` +
      `size ${bounds.max.map((v, i) => (v - bounds.min[i]).toFixed(2)).join(" × ")} m`,
  );
  return bytes.length;
}

await mkdir(output, { recursive: true });
// Lena's car: full detail with interior and openable doors. Front is -Z in the source.
await build(models.neueKlasse, {
  name: "bmw-neue-klasse",
  flip: true,
  length: 4.9,
  keepInterior: true,
  maxTexture: 1024,
});
// Parked cars: simplified, no interior.
await build(models.neueKlasse, {
  name: "bmw-neue-klasse-lod",
  flip: true,
  length: 4.9,
  lod: 0.25,
  keepInterior: false,
  maxTexture: 256,
});
