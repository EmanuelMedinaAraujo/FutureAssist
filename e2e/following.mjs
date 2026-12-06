import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { chromium } from "playwright";

const { values } = parseArgs({
  options: {
    origin: { type: "string" },
    "env-file": { type: "string" },
    screenshots: { type: "string" },
  },
});

const origin = values.origin ?? "http://localhost:18091";
const root = new URL("../", import.meta.url);
let server;
let browser;
let lastFrame;
const errors = [];

try {
  if (!values.origin) {
    server = spawn(
      process.execPath,
      [
        `--env-file-if-exists=${values["env-file"] ?? fileURLToPath(new URL(".env", root))}`,
        fileURLToPath(new URL("apps/server/dist/index.js", root)),
      ],
      {
        env: { ...process.env, NODE_ENV: "production", PORT: "18091" },
        stdio: "ignore",
      },
    );
    let started = false;
    for (let attempt = 0; attempt < 50 && server.exitCode === null; attempt++) {
      const response = await fetch(new URL("/api/health", origin), {
        signal: AbortSignal.timeout(300),
      }).catch(() => undefined);
      if (response?.ok) {
        started = true;
        break;
      }
      await sleep(100);
    }
    assert.ok(started, "Production server did not start on port 18091.");
  }
  browser = await chromium.launch({
    args: [
      "--use-gl=angle",
      "--use-angle=swiftshader",
      "--enable-unsafe-swiftshader",
    ],
  });
  const page = await browser.newPage({
    viewport: { width: 1280, height: 800 },
  });
  page.setDefaultTimeout(85_000);
  const announcements = [];
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("websocket", (socket) => {
    if (new URL(socket.url()).pathname !== "/ws") return;
    socket.on("framesent", ({ payload }) => {
      const message = JSON.parse(String(payload));
      if (message.type === "following.frame") lastFrame = message;
    });
    socket.on("framereceived", ({ payload }) => {
      const message = JSON.parse(String(payload));
      if (message.type === "scene.announce") announcements.push(message);
    });
  });

  await page.goto(new URL("/?scenario=following&quality=low", origin).href);
  await page.getByRole("button", { name: "Play without voice" }).click();
  await page.getByRole("radio", { name: /^Arrive at the garage/ }).waitFor();
  const following = page.getByRole("radio", {
    name: /^Drive home: someone following/,
  });
  if (!(await following.isChecked()))
    throw new Error("?scenario=following did not preselect the scenario.");
  await page.getByRole("button", { name: "Start", exact: true }).click();
  await page.getByRole("heading", { name: "Drive home" }).waitFor();
  await page
    .getByRole("img", { name: "Rear radar and navigation map" })
    .waitFor();
  await page
    .getByText(
      "The grey car behind has followed us through the last three turns.",
      { exact: false },
    )
    .waitFor();
  assert.equal(announcements[0]?.urgency, "medium");
  assert.equal(announcements[0]?.event.gap_m, 20);

  if (values.screenshots) {
    await mkdir(values.screenshots, { recursive: true });
    await page.screenshot({
      path: join(values.screenshots, "following-detected.png"),
    });
  }
  await page.getByRole("button", { name: "Take the detour" }).click();
  await page.getByText("Detour active · Staffed petrol station").waitFor();
  assert.equal(
    await page.locator("main.following").getAttribute("data-route"),
    "detour",
  );
  await page
    .getByText("The grey car is still behind us after the detour.", {
      exact: false,
    })
    .waitFor();
  assert.equal(announcements[1]?.urgency, "high");

  if (values.screenshots) {
    await page.screenshot({
      path: join(values.screenshots, "following-detour.png"),
    });
  }

  await page.getByText("The grey car turned off.", { exact: false }).waitFor();
  await page
    .getByText("Arrived at the petrol station.", { exact: true })
    .waitFor();
  assert.deepEqual(
    announcements.map(({ event }) => event.type),
    ["following_vehicle", "following_vehicle", "following_vehicle_departed"],
  );
  assert.deepEqual(errors, []);
  console.log(
    "Following scenario passed: detection, detour, escalation, departure and arrival.",
  );
} catch (error) {
  console.error(
    "Last rear-sensor frame:",
    lastFrame,
    "Browser errors:",
    errors,
  );
  throw error;
} finally {
  await browser?.close();
  server?.kill();
}
