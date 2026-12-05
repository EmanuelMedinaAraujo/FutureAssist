// Preloaded into the existing E2E process. Observe its page before navigation.
import { chromium } from "playwright";

const at = {};
function hasEnergy(base64, mic) {
  if (!base64) return false;
  const pcm = Buffer.from(base64, "base64");
  let sum = 0;
  for (let i = 0; i + 1 < pcm.length; i += 2) {
    const sample = pcm.readInt16LE(i);
    if (!mic && Math.abs(sample) > 32) return true;
    sum += sample * sample;
  }
  return mic && Math.sqrt(sum / (pcm.length / 2)) / 32768 >= 0.015;
}
function observe(socket) {
  const url = new URL(socket.url());
  const live = url.hostname === "generativelanguage.googleapis.com";
  const app = url.hostname === "127.0.0.1" && url.pathname === "/ws";
  if (!live && !app) return;
  for (const direction of ["framesent", "framereceived"]) {
    socket.on(direction, ({ payload }) => {
      const t = performance.now();
      let m;
      try {
        m = JSON.parse(payload.toString());
      } catch {
        return;
      }
      if (live && direction === "framesent") {
        if (!at.transcript && hasEnergy(m.realtimeInput?.audio?.data, true))
          at.speechEnd = t;
        for (const turn of m.clientContent?.turns ?? [])
          for (const part of turn.parts ?? []) {
            if (part.text === "[ACTION_RESULT action=flash_lights status=done]")
              at.actionResult ??= t;
            if (part.text?.startsWith("[ANNOUNCE urgency=medium]"))
              at.announcement ??= t;
          }
      } else if (
        live &&
        m.serverContent?.modelTurn?.parts?.some((p) =>
          hasEnergy(p.inlineData?.data, false),
        )
      ) {
        if (at.announcement) at.warningAudio ??= t;
        else if (at.actionResult) at.replyAudio ??= t;
      } else if (
        app &&
        direction === "framesent" &&
        m.type === "voice.transcript" &&
        m.final &&
        m.source === "microphone" &&
        m.role === "user" &&
        m.text
          .toLowerCase()
          .replace(/[^a-z]+/g, " ")
          .trim() === "mara please flash my lights"
      ) {
        at.transcript ??= t;
      } else if (
        app &&
        direction === "framereceived" &&
        m.type === "vehicle.command" &&
        m.actions.length === 1 &&
        m.actions[0] === "flash_lights"
      )
        at.command ??= t;
    });
  }
}
const launch = chromium.launch.bind(chromium);
chromium.launch = async (...options) => {
  const browser = await launch(...options);
  const newPage = browser.newPage.bind(browser);
  browser.newPage = async (...args) => {
    const page = await newPage(...args);
    page.on("websocket", observe);
    return page;
  };
  return browser;
};
process.on("exit", () => console.log(`BENCH_TIMESTAMPS ${JSON.stringify(at)}`));
