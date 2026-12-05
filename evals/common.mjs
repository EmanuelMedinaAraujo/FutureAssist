import { execFileSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmdirSync,
  writeFileSync,
} from "node:fs";
import { resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { parseEnv } from "node:util";

function defaultEnvFile() {
  const project = fileURLToPath(new URL("../", import.meta.url));
  const localEnvFile = resolve(project, ".env");
  if (existsSync(localEnvFile)) return localEnvFile;
  try {
    const [main] = execFileSync("git", ["worktree", "list", "--porcelain"], {
      cwd: project,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).split("\n", 1);
    if (main.startsWith("worktree "))
      return resolve(main.slice("worktree ".length), ".env");
  } catch {
    // A submission ZIP has no Git metadata.
  }
  return localEnvFile;
}

export const envFile = process.env.EVAL_ENV_FILE || defaultEnvFile();
export function geminiKey() {
  const key = parseEnv(readFileSync(envFile, "utf8")).GEMINI_API_KEY?.trim();
  if (!key) throw Error("GEMINI_API_KEY missing from EVAL_ENV_FILE");
  return key;
}
export function cases() {
  const doc = readFileSync(
    new URL("../docs/agent-prompt.md", import.meta.url),
    "utf8",
  );
  const block = doc.match(/### JSON fixtures\s+`{3}json\n([\s\S]*?)\n`{3}/);
  const items = JSON.parse(block[1]);
  if (
    new Set(items.map((item) => item.id)).size !== items.length ||
    items.length !== 25
  )
    throw Error("Review scorer coverage for the updated fixture suite");
  return items;
}
export function save(section, payload) {
  const directory = new URL("./results/", import.meta.url);
  mkdirSync(directory, { recursive: true });
  // Independent benchmark processes may finish at the same instant.
  const lock = new URL(".latest.lock/", directory);
  const deadline = Date.now() + 5000;
  for (;;) {
    try {
      mkdirSync(lock);
      break;
    } catch (error) {
      if (error.code !== "EEXIST" || Date.now() > deadline) throw error;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20);
    }
  }
  try {
    const file = new URL("latest.json", directory);
    let latest = {};
    try {
      latest = JSON.parse(readFileSync(file, "utf8"));
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
    }
    latest[section] = {
      measuredAt: new Date().toISOString(),
      revision: execFileSync("git", ["rev-parse", "HEAD"], {
        encoding: "utf8",
      }).trim(),
      ...payload,
    };
    const temp = new URL(`latest-${process.pid}.tmp`, directory);
    writeFileSync(temp, `${JSON.stringify(latest, null, 2)}\n`);
    renameSync(temp, file);
  } finally {
    rmdirSync(lock);
  }
}
export async function retryQuota(fn) {
  for (let attempt = 0; ; attempt++) {
    try {
      return await fn();
    } catch (error) {
      if (!error.quota || attempt >= 2) throw error;
      const delay = Math.max(error.retryMs || 0, 15000 * 2 ** attempt);
      console.warn(
        `Gemini quota limit. Retrying in ${Math.ceil(delay / 1000)} s.`,
      );
      await sleep(delay);
    }
  }
}
