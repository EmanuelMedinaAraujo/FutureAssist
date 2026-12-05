import type { SessionSnapshot } from "@night-companion/shared";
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
  const [player] = useState(() => new GaragePlayer(connection.send));
  const [session, setSession] = useState<SessionSnapshot>();
  const startedOffer = useRef<string>(null);
  const [, refresh] = useState(0);
  const api = useRef(voice);
  api.current = voice;
  const { disconnect, subscribe } = connection;
  const connectionApi = useRef(disconnect);
  connectionApi.current = disconnect;
  const simulateDrop = useRef(() => {
    connectionApi.current();
    void api.current.drop();
  });
  const sessionId = session?.sessionId;
  const stage = session?.state;

  useEffect(() => {
    if (
      stage !== "GUARD_MODE" ||
      !sessionId ||
      startedOffer.current === sessionId
    )
      return;
    startedOffer.current = sessionId;
    void api.current.start();
  }, [sessionId, stage]);

  useEffect(
    () =>
      subscribe((message) => {
        if (message.type === "hello" && !message.resumed) player.reset();
        if (message.type === "session.state") {
          player.sessionState = message.state;
          setSession(message);
        }
        if (message.type === "session.drop") simulateDrop.current();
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
    session,
    simulateDrop: simulateDrop.current,
    send: connection.send,
    update: (action: () => void) => {
      action();
      refresh((n) => n + 1);
    },
  };
}
export type GarageControls = ReturnType<typeof useGarage>;
