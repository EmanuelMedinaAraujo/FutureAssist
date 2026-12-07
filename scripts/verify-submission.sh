#!/usr/bin/env bash
# Requires Podman, Node.js 24+, npm, curl, unzip, and Chromium or Playwright Chromium.
set -euo pipefail

if [[ $# != 2 && $# != 3 ]] || [[ ! -f $1 || ($# == 3 && ! -f $2) ]]; then
  printf 'Usage: %s <submission.zip> [<env-file>] <screenshot-directory>\n' "${0##*/}" >&2
  exit 2
fi
archive=$(realpath -- "$1")
env_file=
if [[ $# == 3 ]]; then env_file=$(realpath -- "$2"); fi
mkdir -p -- "${!#}"
screenshots=$(realpath -- "${!#}")

umask 077
scratch=$(mktemp -d /tmp/night-companion-verify.XXXXXXXX)
project=night-companion-verify-${scratch##*.}
project=${project,,}
image=localhost/$project
compose=()
container=
cleanup() {
  local result=$?
  if (("${#compose[@]}")); then
    "${compose[@]}" down -v --rmi local || result=1
  else
    podman rm -f --ignore "$project" >/dev/null || result=1
    podman image rm --ignore "$image" >/dev/null || result=1
  fi
  cd /
  rm -rf -- "$scratch"
  exit "$result"
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

# The scratch directory is private. Preserve readable file modes for the image's node user.
(umask 022; unzip -q "$archive" -d "$scratch")
cd -- "$scratch"
if [[ -n $env_file ]]; then install -m 600 -- "$env_file" .env; fi
[[ -s .env ]] || { printf 'Provide the demo .env in the ZIP or as an argument.\n' >&2; exit 1; }
chmod 600 .env

container_port=8080
if podman compose version >/dev/null 2>&1; then
  container_port=$(node --input-type=module -e '
    import { createServer } from "node:net";
    const listener = createServer().listen(0, "127.0.0.1", () => {
      console.log(listener.address().port);
      listener.close();
    });
  ')
  export APP_PORT=$container_port
  cat > verify-compose.yaml <<'YAML'
services:
  app:
    environment:
      TELEGRAM_BOT_TOKEN: ""
YAML
  compose=(podman compose -p "$project" -f compose.yaml -f verify-compose.yaml)
  "${compose[@]}" up -d --build
  # `compose ps -q app` is not portable: podman-compose rejects the service name.
  container=$(podman ps -aq --filter "label=com.docker.compose.project=$project" \
    --filter label=com.docker.compose.service=app | head -n 1)
  [[ -n $container ]] || { printf 'Could not find the app container.\n' >&2; exit 1; }
else
  printf 'No Podman Compose provider found. Using podman build and podman run.\n'
  podman build -t "$image" .
  container=$(podman run -d --name "$project" --env-file .env \
    -e TELEGRAM_BOT_TOKEN= -p "127.0.0.1::$container_port" "$image")
fi
origin=http://$(podman port "$container" "$container_port/tcp")

for ((attempt=1; attempt<=45; attempt++)); do
  if curl --silent --fail --max-time 2 "$origin/api/health"; then
    printf '\nHealthy at %s\n' "$origin"
    break
  fi
  if [[ $(podman inspect --format '{{.State.Running}}' "$container") != true ]]; then
    printf 'The submission container exited before it became healthy.\n' >&2
    exit 1
  fi
  if ((attempt == 45)); then
    printf 'The submission container did not become healthy.\n' >&2
    exit 1
  fi
  sleep 1
done

curl --silent --show-error --fail --max-time 15 "$origin/api/preflight" |
  node --input-type=module -e '
    import { readFileSync } from "node:fs";
    const { checks, provider, providers } = JSON.parse(readFileSync(0, "utf8"));
    if (provider !== "elevenlabs" || !providers.some(({ id, model }) => id === provider && model === "eleven_realtime_v1_max"))
      throw new Error("The reviewer build must start with ElevenLabs Max.");
    if (providers.some(({ configured }) => !configured))
      throw new Error("At least one reviewer voice provider needs setup.");
    console.log(JSON.stringify(checks.map(({ id, status }) => ({ id, status }))));
    const expected = ["server", "voice-key", "assistant-agent"];
    if (!expected.every((id) => checks.some((check) => check.id === id && check.status === "ok"))) {
      console.error(checks.filter(({ status }) => status !== "ok").map(({ hint }) => hint).join("\n"));
      process.exitCode = 1;
    }
  '

image_id=$(podman inspect --format '{{.Image}}' "$container")
printf 'Image size: %s bytes\n' "$(podman image inspect --format '{{.Size}}' "$image_id")"
excluded=$(podman exec "$container" find /app \( -name '.env' -o -name '.env.*' \
  -o -path '/app/docs' -o -path '/app/evals' -o -path '/app/spikes' \) -print)
if [[ -n $excluded ]]; then
  printf 'Unexpected files in the runtime image:\n%s\n' "$excluded" >&2
  exit 1
fi

npx -y pnpm@10.34.9 install --frozen-lockfile
npx -y pnpm@10.34.9 build
node --input-type=module <<'JS'
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { createServer } from "node:net";
import { setTimeout as pause } from "node:timers/promises";

const listener = createServer().listen(0, "127.0.0.1");
await once(listener, "listening");
const { port } = listener.address();
await new Promise((resolve) => listener.close(resolve));
const app = spawn(process.execPath, ["apps/server/dist/index.js"], {
  env: { ...process.env, NODE_ENV: "production", BIND_HOST: "127.0.0.1", PORT: String(port), TELEGRAM_BOT_TOKEN: "" },
  stdio: "ignore",
});
const exited = once(app, "exit");
try {
  const origin = `http://127.0.0.1:${port}`;
  let health;
  for (let attempt = 0; attempt < 30; attempt++) {
    health = await fetch(origin + "/api/health", { signal: AbortSignal.timeout(600) }).catch(() => undefined);
    if (health?.ok) break;
    await pause(250);
  }
  assert.ok(health?.ok, "Manually built server did not start.");
  assert.equal((await fetch(origin + "/")).status, 200);
  const catalog = await (await fetch(origin + "/api/voice/providers")).json();
  assert.equal(catalog.provider, "elevenlabs");
  assert.ok(catalog.providers.every(({ configured }) => configured));
  console.log("Extracted ZIP builds and serves all three configured providers without Docker.");
} finally {
  app.kill();
  await exited;
}
JS

node --input-type=module - "$origin" "$screenshots" <<'JS'
import { existsSync } from "node:fs";
import { join } from "node:path";
import { chromium } from "playwright";

const [origin, screenshots] = process.argv.slice(2);
const system = "/usr/bin/chromium";
const executablePath =
  !existsSync(chromium.executablePath()) && existsSync(system) ? system : undefined;
const browser = await chromium.launch({
  executablePath,
  args: [
    "--use-fake-ui-for-media-stream",
    "--use-fake-device-for-media-stream",
    "--enable-unsafe-swiftshader",
  ],
});
try {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  page.setDefaultTimeout(15_000);
  async function capture(name) {
    const path = join(screenshots, name + ".png");
    await page.screenshot({ path, fullPage: true });
    console.log(path);
  }

  await page.goto(new URL("/?quality=low", origin).href);
  const allowMic = page.getByRole("button", { name: "Allow microphone" });
  await allowMic.click();
  const start = page.getByRole("button", { name: "Start", exact: true });
  await page.waitForFunction(() => {
    const checks = [...document.querySelectorAll(".check-row")];
    return checks.length === 4 && checks.every((check) => check.dataset.status === "ok");
  });
  await capture("boot");
  await page.getByRole("button", { name: "Continue", exact: true }).click();
  await start.click();
  await page.waitForFunction(
    () => window.__nightCompanion?.game.signals.gear === "D",
  );
  await page.locator(".game-viewport canvas").waitFor();
  await capture("main");

  await page.reload();
  await page.getByRole("button", { name: "Play without voice" }).click();
  await start.click();
  await page.waitForFunction(
    () => window.__nightCompanion?.game.signals.gear === "D",
  );
  await page.waitForSelector('.game-loading[data-loaded="true"]', { timeout: 120_000 });
  await page.keyboard.press("Enter");
  await page.waitForSelector('.game[data-ready="true"]');
  await page.keyboard.press("Space");
  await page.waitForFunction(() => window.__nightCompanion.game.canExit);
  await page.keyboard.press("Escape");
  await page
    .getByRole("dialog", { name: "Paused" })
    .getByRole("button", { name: "Resume" })
    .click();
  await capture("garage-demo");
} finally {
  await browser.close();
}
JS

node e2e/companion.mjs --origin "$origin"
