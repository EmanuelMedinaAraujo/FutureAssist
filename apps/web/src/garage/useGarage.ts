import { formatContext, type SceneContext } from "@night-companion/shared";
import { useEffect, useRef, useState } from "react";
import type { useConnection } from "../useConnection";
import type { VoiceControls } from "../voice/useVoice";
import { GaragePlayer } from "./player";

function soundHorn(audio: AudioContext | null) {
  if (audio?.state !== "running") return;
  const now = audio.currentTime;
  const gain = audio.createGain();
  gain.gain.setValueAtTime(0.001, now);
  gain.gain.exponentialRampToValueAtTime(0.046, now + 0.03);
  gain.gain.setValueAtTime(0.046, now + 0.43);
  gain.gain.exponentialRampToValueAtTime(0.001, now + 0.57);
  gain.connect(audio.destination);
  for (const frequency of [349, 440]) {
    const osc = audio.createOscillator();
    osc.type = "triangle";
    osc.frequency.value = frequency;
    osc.connect(gain);
    osc.onended = () => {
      osc.disconnect();
      if (frequency === 440) gain.disconnect();
    };
    osc.start(now);
    osc.stop(now + 0.58);
  }
}

export function useGarage(
  connection: ReturnType<typeof useConnection>,
  voice: VoiceControls,
  audio: AudioContext | null,
) {
  const [player] = useState(
    () => new GaragePlayer(connection.send, connection.send),
  );
  const [, refresh] = useState(0);
  const api = useRef(voice);
  api.current = voice;
  const context = useRef<SceneContext>(null);
  const live = voice.state === "listening" || voice.state === "speaking";
  const { subscribe } = connection;
  useEffect(() => {
    if (live && context.current)
      api.current.injectContext(formatContext(context.current));
  }, [live]);
  useEffect(
    () =>
      subscribe((message) => {
        if (message.type === "hello") {
          player.reset();
          context.current = null;
        }
        if (
          message.type === "scene.context" ||
          message.type === "scene.announce" ||
          message.type === "session.drop" ||
          message.type === "vehicle.signals"
        ) {
          if (
            message.type === "vehicle.signals" &&
            message.signals.horn &&
            !player.signals.horn
          )
            soundHorn(audio);
          player.receive(message);
          const call = api.current;
          if (message.type === "session.drop")
            void call.close("connection_lost");
          if (message.type === "scene.context")
            context.current = message.context;
          if (call.state === "listening" || call.state === "speaking") {
            if (message.type === "scene.context")
              call.injectContext(formatContext(message.context));
            if (message.type === "scene.announce")
              void call
                .announce(message.event, message.urgency)
                .catch(() => undefined);
          }
        }
        refresh((n) => n + 1);
      }),
    [subscribe, player, audio],
  );
  useEffect(() => {
    let prev = performance.now(),
      painted = prev,
      id = 0;
    function frame(now: number) {
      const wasPlaying = player.playing;
      player.tick((now - prev) / 1000);
      prev = now;
      if (
        (wasPlaying && now - painted >= 120) ||
        (wasPlaying && !player.playing)
      ) {
        painted = now;
        refresh((n) => n + 1);
      }
      id = requestAnimationFrame(frame);
    }
    id = requestAnimationFrame(frame);
    const clear = () => player.keys.clear();
    window.addEventListener("blur", clear);
    return () => {
      cancelAnimationFrame(id);
      window.removeEventListener("blur", clear);
    };
  }, [player]);
  return {
    player,
    send: connection.send,
    update: (action: () => void) => {
      action();
      refresh((n) => n + 1);
    },
  };
}
export type GarageControls = ReturnType<typeof useGarage>;
