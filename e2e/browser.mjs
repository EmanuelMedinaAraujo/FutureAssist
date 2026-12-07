import { readFile } from "node:fs/promises";

export async function installMicrophone(
  page,
  names,
  { keepAlive = false, extraClips = {} } = {},
) {
  const fixtures = Object.fromEntries(
    await Promise.all(
      names.map(async (name) => {
        const wav = await readFile(
          new URL(`fixtures/${name}.wav`, import.meta.url),
        );
        return [name, wav.toString("base64")];
      }),
    ),
  );
  // Chromium loops a --use-file-for-fake-audio-capture WAV. Use one silent
  // MediaStream and play each WAV once into it when the app is ready.
  await page.addInitScript(
    ({ clips, keepAlive }) => {
      let audio;
      let microphone;
      let roomTone;
      navigator.mediaDevices.getUserMedia = async () => {
        audio ??= new AudioContext();
        await audio.resume();
        microphone = audio.createMediaStreamDestination();
        if (keepAlive) {
          roomTone?.stop();
          roomTone = audio.createOscillator();
          roomTone.frequency.value = 83;
          const quiet = audio.createGain();
          quiet.gain.value = 0.004;
          roomTone.connect(quiet).connect(microphone);
          roomTone.start();
        }
        return microphone.stream;
      };
      globalThis.playMicFixture = async (name) => {
        if (
          !microphone?.stream
            .getAudioTracks()
            .some((track) => track.readyState === "live")
        )
          throw new Error(
            "The voice provider is not capturing microphone audio.",
          );
        const wav = Uint8Array.from(atob(clips[name]), (byte) =>
          byte.charCodeAt(0),
        );
        const source = audio.createBufferSource();
        source.buffer = await audio.decodeAudioData(wav.buffer);
        source.connect(microphone);
        source.onended = () => source.disconnect();
        const samples = source.buffer.getChannelData(0);
        let last = samples.length - 1;
        while (last > 0 && Math.abs(samples[last]) < 0.015) last--;
        const startedAt = performance.timeOrigin + performance.now();
        source.start();
        return {
          startedAt,
          endedAt: startedAt + (last * 1000) / source.buffer.sampleRate,
        };
      };
    },
    { clips: { ...fixtures, ...extraClips }, keepAlive },
  );
}

export async function bootGame(page, origin, until, provider) {
  await page.goto(new URL("/?quality=low", origin).href);
  await page.getByRole("button", { name: "Allow microphone" }).click();
  const proceed = page.getByRole("button", { name: "Continue", exact: true });
  await until(
    "startup checks",
    async () => {
      const failed = page.locator(
        '.check-row[data-status="error"], .check-row[data-status="warn"]',
      );
      if (await failed.count())
        throw new Error(
          (await failed.first().locator(".check-hint").textContent()) ??
            "Startup check failed.",
        );
      return proceed.isEnabled();
    },
    35_000,
  );
  await proceed.click();
  if (provider) {
    const model = page.getByLabel("Voice model");
    await model.selectOption(provider);
    await until(
      "the chosen voice model",
      async () => {
        const status = await page
          .locator("#voice-provider-status")
          .textContent();
        if (status?.endsWith("Ready")) return true;
        if (status && !status.includes("Checking")) throw new Error(status);
        return false;
      },
      35_000,
    );
  }
  await page.getByRole("button", { name: "Start", exact: true }).click();
  // Wait for the server to acknowledge the drive-in setup before skipping it.
  await page.waitForFunction(
    () => window.__nightCompanion?.game.signals.gear === "D",
  );
  // Once the models have loaded and shaders compiled, any key starts the
  // game clock.
  await page.waitForSelector('.game-loading[data-loaded="true"]', {
    timeout: 120_000,
  });
  await page.keyboard.press("Enter");
  await page.waitForSelector('.game[data-ready="true"]');
}

export async function openPause(page) {
  const pause = page.getByRole("dialog", { name: "Paused" });
  if (await pause.isVisible()) return pause;
  // Side panels (developer tools, friends' phones) keep the game running;
  // Esc closes them first, then opens the pause menu.
  for (const name of ["Close developer tools", "Close friends’ phones"]) {
    const close = page.getByRole("button", { name, exact: true });
    if (await close.isVisible()) await close.click();
  }
  await page.keyboard.press("Escape");
  await pause.waitFor();
  return pause;
}

export async function openDeveloperTools(page) {
  const panel = page.getByRole("complementary", { name: "Developer tools" });
  if (await panel.isVisible()) return panel;
  const pause = await openPause(page);
  await pause.getByRole("button", { name: "Developer tools" }).click();
  return page.getByRole("complementary", { name: "Developer tools" });
}
