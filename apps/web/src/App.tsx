import type { VoiceProviderName } from "@night-companion/shared";
import { useEffect, useRef, useState } from "react";
import { type BootVoice, SystemCheck, TitleScreen } from "./BootScreen";
import { GameApp } from "./game/GameApp";
import "./safety/safety.css";

export function App() {
  const [started, setStarted] = useState<{
    provider: VoiceProviderName;
    voice: boolean;
  }>();
  const [checked, setChecked] = useState<BootVoice>();
  const [recheck, setRecheck] = useState<VoiceProviderName>();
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
        provider={started.provider}
        voiceEnabled={started.voice}
        onQuit={quit}
      />
    );
  if (!checked)
    return (
      <SystemCheck
        provider={recheck}
        unlockAudio={unlockAudio}
        onDone={setChecked}
      />
    );
  return (
    <TitleScreen
      checked={checked}
      onRecheck={(provider) => {
        setRecheck(provider);
        setChecked(undefined);
      }}
      onStart={(provider, voice) => {
        unlockAudio();
        setChecked({ ...checked, provider, voice });
        setStarted({ provider, voice });
      }}
    />
  );
}
