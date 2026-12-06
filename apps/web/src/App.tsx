import { lazy, Suspense, useEffect, useRef, useState } from "react";
import { BootScreen } from "./BootScreen";
import { GameApp } from "./game/GameApp";
import "./safety/safety.css";

export type Scenario = "garage" | "following";

const FollowingApp = lazy(() =>
  import("./following/FollowingApp").then((module) => ({
    default: module.FollowingApp,
  })),
);

export function App() {
  const [started, setStarted] = useState<{
    scenario: Scenario;
    voice: boolean;
  }>();
  const preferred =
    new URLSearchParams(location.search).get("scenario") === "following"
      ? "following"
      : "garage";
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

  if (started?.scenario === "following")
    return (
      <Suspense fallback={<p role="status">Loading city…</p>}>
        <FollowingApp
          audio={audio.current}
          voiceEnabled={started.voice}
          onQuit={quit}
        />
      </Suspense>
    );
  if (started) return <GameApp audio={audio.current} onQuit={quit} />;
  return (
    <BootScreen
      preferred={preferred}
      unlockAudio={unlockAudio}
      onStart={(scenario, voice) => {
        unlockAudio();
        setStarted({ scenario, voice });
      }}
    />
  );
}
