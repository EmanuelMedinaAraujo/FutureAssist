import { useEffect, useRef, useState } from "react";
import { BootScreen } from "./BootScreen";
import { useConnection } from "./useConnection";
import { DemoEvents } from "./voice/DemoEvents";
import { useVoice } from "./voice/useVoice";
import { VoicePanel } from "./voice/VoicePanel";

function Dashboard() {
  const connection = useConnection();
  const voice = useVoice(connection);
  const [drawerOpen, setDrawerOpen] = useState(false);

  useEffect(() => {
    function handleKey(event: KeyboardEvent) {
      if (event.key === "Escape") setDrawerOpen(false);
      if (
        event.repeat ||
        event.altKey ||
        event.ctrlKey ||
        event.metaKey ||
        event.shiftKey
      )
        return;
      if (
        event.target instanceof HTMLElement &&
        (event.target.isContentEditable ||
          event.target.matches("input, textarea, select"))
      )
        return;
      if (event.key.toLowerCase() === "d") setDrawerOpen((open) => !open);
    }

    window.addEventListener("keydown", handleKey);
    return () => window.removeEventListener("keydown", handleKey);
  }, []);

  return (
    <div className="dashboard">
      <header className="dashboard-header">
        <div className="dashboard-title">
          <div className="companion-mark" aria-hidden="true">
            <span />
          </div>
          <h1>Night Companion</h1>
        </div>
        <div className="dashboard-actions">
          <span
            className="connection"
            data-connected={connection.connected}
            role="status"
          >
            {connection.connected ? "Connected" : "Connecting"}
          </span>
          <button
            type="button"
            className="button secondary-button"
            aria-expanded={drawerOpen}
            aria-controls="demo-drawer"
            aria-keyshortcuts="D"
            onClick={() => setDrawerOpen((open) => !open)}
          >
            Demo controls <kbd>D</kbd>
          </button>
        </div>
      </header>
      <main className="display-grid">
        <section className="car-display" aria-labelledby="car-title">
          <h2 id="car-title">Car display</h2>
          <VoicePanel voice={voice} />
        </section>
        <section className="phone-frame" aria-labelledby="phone-title">
          <div className="phone-screen">
            <div className="phone-camera" aria-hidden="true" />
            <h2 id="phone-title">Phone</h2>
            <div className="phone-home" aria-hidden="true" />
          </div>
        </section>
      </main>
      <aside
        className="demo-drawer"
        id="demo-drawer"
        aria-labelledby="drawer-title"
        hidden={!drawerOpen}
      >
        <div className="drawer-header">
          <h2 id="drawer-title">Demo controls</h2>
          <button
            type="button"
            className="button secondary-button"
            onClick={() => setDrawerOpen(false)}
            aria-label="Close demo controls"
          >
            ✕
          </button>
        </div>
        <DemoEvents voice={voice} />
      </aside>
    </div>
  );
}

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
    <Dashboard />
  ) : (
    <BootScreen unlockAudio={unlockAudio} onStart={() => setStarted(true)} />
  );
}
