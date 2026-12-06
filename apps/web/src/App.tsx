import { useEffect, useRef, useState } from "react";
import { SystemCheck, TitleScreen } from "./BootScreen";
import { GameApp } from "./game/GameApp";
import "./safety/safety.css";

export function App() {
  const [started, setStarted] = useState<{ voice: boolean }>();
  // The system check runs once; quitting a game returns to the title.
  const [voice, setVoice] = useState<boolean>();
  const quit = () => setStarted(undefined);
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

  if (started)
    return (
      <GameApp
        audio={audio.current}
        voiceEnabled={started.voice}
        onQuit={quit}
      />
    );
  if (voice === undefined)
    return <SystemCheck unlockAudio={unlockAudio} onDone={setVoice} />;
  return (
    <TitleScreen
      voice={voice}
      onRecheck={() => setVoice(undefined)}
      onStart={() => {
        unlockAudio();
        setStarted({ voice });
      }}
    />
  );
}
