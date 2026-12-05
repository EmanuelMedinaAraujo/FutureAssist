import { useEffect, useRef, useState } from "react";
import { BootScreen } from "./BootScreen";
import { GameApp } from "./game/GameApp";
import "./safety/safety.css";

export function App() {
  const [started, setStarted] = useState(false);
  const audio = useRef<AudioContext>(null);

  useEffect(
    () => () => {
      void audio.current?.close().catch(() => undefined);
      audio.current = null;
    },
    [],
  );

  function unlockAudio() {
    if (typeof AudioContext === "undefined") return;
    try {
      audio.current ??= new AudioContext();
      void audio.current.resume().catch(() => undefined);
    } catch {
      // Microphone access can still succeed without a Web Audio context.
    }
  }

  return started ? (
    <GameApp audio={audio.current} onQuit={() => setStarted(false)} />
  ) : (
    <BootScreen
      unlockAudio={unlockAudio}
      onStart={() => {
        unlockAudio();
        setStarted(true);
      }}
    />
  );
}
