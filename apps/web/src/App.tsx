import { useEffect, useRef, useState } from "react";
import { BootScreen } from "./BootScreen";
import { CompanionPhone } from "./garage/CompanionPhone";
import { DemoGarage } from "./garage/DemoGarage";
import { GarageDisplay } from "./garage/GarageDisplay";
import { useGarage } from "./garage/useGarage";
import "./garage/garage.css";
import { FriendPhones, useFriendPhones } from "./safety/FriendPhones";
import { Settings } from "./safety/Settings";
import "./safety/safety.css";
import { useConnection } from "./useConnection";
import { DemoEvents } from "./voice/DemoEvents";
import { useVoice } from "./voice/useVoice";
import { VoicePanel } from "./voice/VoicePanel";

function Dashboard({ audio }: { audio: AudioContext | null }) {
  const connection = useConnection();
  const surroundings = useRef<() => unknown>(null);
  const voice = useVoice(connection, () => surroundings.current?.());
  const garage = useGarage(connection, voice, audio);
  surroundings.current = () =>
    connection.connected
      ? garage.player.surroundings()
      : { status: "unavailable" };
  const [drawerOpen, setDrawerOpen] = useState(false);
  const { session } = garage;
  const [phonesOpen, setPhonesOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const friendAlerts = useFriendPhones(connection);

  useEffect(() => {
    function handleKey(event: KeyboardEvent) {
      if (event.key === "Escape") setDrawerOpen(false);
      if (settingsOpen) return;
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
  }, [settingsOpen]);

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
          <button
            type="button"
            className="button secondary-button safety-icon-button"
            aria-label="Settings"
            onClick={() => setSettingsOpen(true)}
          >
            <span aria-hidden="true">⚙︎</span>
          </button>
        </div>
      </header>
      <main className="display-grid">
        <section className="car-display" aria-labelledby="car-title">
          <h2 className="sr-only" id="car-title">
            Car display
          </h2>
          <GarageDisplay garage={garage} drawerOpen={drawerOpen} />
          <div className="companion-panel">
            <p className="overline">Voice companion</p>
            <h2>Mara</h2>
            {session?.onPhone ? (
              <div className="handover-card" role="status">
                <strong>
                  {session.state === "COMPANION_PHONE"
                    ? "Mara is with you on your phone"
                    : session.state === "DROPPED"
                      ? "Phone connection lost"
                      : session.state === "ENDED_SAFE"
                        ? "Walk complete"
                        : session.state === "ENDED_BY_USER"
                          ? "Call ended"
                          : "Safety follow-up"}
                </strong>
              </div>
            ) : (
              <>
                {session?.state === "OFFERED" && (
                  <div className="offer-controls">
                    <p>Mara would like to keep you company.</p>
                    <button
                      type="button"
                      className="button primary-button"
                      onClick={() =>
                        garage.send({
                          type: "session.offer_response",
                          accept: true,
                        })
                      }
                    >
                      Stay with me
                    </button>
                    <button
                      type="button"
                      className="button secondary-button"
                      onClick={() =>
                        garage.send({
                          type: "session.offer_response",
                          accept: false,
                        })
                      }
                    >
                      No thanks
                    </button>
                  </div>
                )}
                {session?.state === "COMPANION_CAR" && (
                  <p className="handover-card">
                    Open the driver door to continue on your phone.
                  </p>
                )}
                <VoicePanel
                  voice={voice}
                  offering={session?.state === "OFFERED"}
                />
              </>
            )}
          </div>
        </section>
        <CompanionPhone
          player={garage.player}
          session={session}
          voice={voice}
        />
        {phonesOpen && (
          <FriendPhones
            alerts={friendAlerts}
            connection={connection}
            close={() => setPhonesOpen(false)}
          />
        )}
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
        <section className="demo-friends" aria-labelledby="demo-friends-title">
          <h3 id="demo-friends-title">Friends’ phones</h3>
          <button
            type="button"
            className="button secondary-button"
            aria-expanded={phonesOpen}
            onClick={() => {
              setPhonesOpen(true);
              setDrawerOpen(false);
            }}
          >
            Show friends’ phones
          </button>
        </section>
        <DemoGarage garage={garage} />
        <DemoEvents voice={voice} />
      </aside>
      {settingsOpen && <Settings close={() => setSettingsOpen(false)} />}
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
    <Dashboard audio={audio.current} />
  ) : (
    <BootScreen unlockAudio={unlockAudio} onStart={() => setStarted(true)} />
  );
}
