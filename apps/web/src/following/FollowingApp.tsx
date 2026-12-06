import type { FollowingEvent } from "@night-companion/shared";
import { useEffect, useRef, useState } from "react";
import { GameAudio } from "../game/audio";
import { Subtitles, VoiceRibbon } from "../game/Hud";
import { useConnection } from "../useConnection";
import { useVoice } from "../voice/useVoice";
import { CityScene } from "./CityScene";
import { DriveDisplay } from "./DriveDisplay";
import { Drive } from "./drive";
import "./following.css";

function notice(event: FollowingEvent) {
  if (event.type === "following_vehicle_departed")
    return "The grey car turned off. We’ll continue to the petrol station.";
  if (event.action === "offer_help")
    return "The grey car is still behind us after the detour. Would you like Mara to alert a friend? If you need emergency help in Germany, call 112.";
  const turns = event.turns === 3 ? "three" : event.turns;
  const observation =
    event.turns >= 3
      ? `The grey car behind has followed us through the last ${turns} turns.`
      : `The grey car has stayed about ${event.gap_m} metres behind us for two minutes.`;
  return `${observation} We can take a well-lit route to a staffed petrol station.`;
}

export function FollowingApp({
  audio,
  voiceEnabled,
  onQuit,
}: {
  audio: AudioContext | null;
  voiceEnabled: boolean;
  onQuit: () => void;
}) {
  const connection = useConnection();
  const { send, subscribe } = connection;
  const [drive] = useState(() => new Drive());
  const [display] = useState(() => new DriveDisplay());
  const [sound] = useState(() => new GameAudio(audio));
  const [event, setEvent] = useState<FollowingEvent>();
  const [paused, setPaused] = useState(false);
  const [waiting, setWaiting] = useState(false);
  const [, refresh] = useState(0);
  const ready = useRef(false);
  const displayHost = useRef<HTMLDivElement>(null);
  const voice = useVoice(connection);
  const startVoice = useRef(voice.start);
  startVoice.current = voice.start;

  useEffect(() => {
    const host = displayHost.current;
    host?.append(display.canvas);
    display.draw(drive, false);
    return () => display.canvas.remove();
  }, [display, drive]);

  useEffect(() => () => display.texture.dispose(), [display]);

  useEffect(() => {
    if (paused) {
      sound.stopAll();
      return;
    }
    sound.startAmbience();
    sound.engineOn();
    return () => sound.stopAll();
  }, [paused, sound]);

  useEffect(() => {
    const pauseOnEscape = (key: KeyboardEvent) => {
      if (key.key === "Escape" && !key.repeat) setPaused((value) => !value);
    };
    window.addEventListener("keydown", pauseOnEscape);
    return () => window.removeEventListener("keydown", pauseOnEscape);
  }, []);

  useEffect(
    () =>
      subscribe((message) => {
        if (message.type === "hello") {
          if (!message.resumed) {
            send({ type: "simulation.reset" });
            send({
              type: "vehicle.set",
              patch: {
                location: "street",
                ignition: true,
                gear: "D",
                headlights: true,
              },
            });
            if (voiceEnabled) void startVoice.current(false, "following");
          }
          ready.current = true;
        }
        if (message.type === "following.detour") {
          drive.detouring = true;
          setWaiting(false);
          display.draw(drive, true);
          refresh((value) => value + 1);
        }
        if (
          message.type === "scene.announce" &&
          (message.event.type === "following_vehicle" ||
            message.event.type === "following_vehicle_departed")
        ) {
          setEvent(message.event);
          display.draw(drive, message.event.type === "following_vehicle");
        }
      }),
    [subscribe, send, drive, display, voiceEnabled],
  );

  const step = (dt: number) => {
    if (!ready.current || !connection.connected || paused || drive.arrived)
      return;
    const frame = drive.tick(dt);
    if (!frame) return;
    send(frame);
    display.draw(drive, event?.type === "following_vehicle");
    refresh((value) => value + 1);
    if (drive.arrived) sound.engineOff();
  };

  const offered =
    event?.type === "following_vehicle" && event.action === "lit_detour";
  const help =
    event?.type === "following_vehicle" && event.action === "offer_help";
  const live = voice.state === "listening" || voice.state === "speaking";

  return (
    <main
      className="following"
      data-route={drive.detouring ? "detour" : "home"}
    >
      <div className="following-world">
        <CityScene drive={drive} display={display} step={step} />
      </div>
      <header className="following-heading">
        <h1>Drive home</h1>
        <p>Altstadt · 23:47</p>
      </header>
      <p className="following-rear">Rear camera</p>
      <section className="following-status" aria-label="Mara and navigation">
        <div className="following-notice" aria-live="polite">
          {event && <p>{notice(event)}</p>}
          {drive.detouring && (
            <p className="following-route">
              Detour active · Staffed petrol station
            </p>
          )}
          {drive.arrived && (
            <p>
              {drive.detouring
                ? "Arrived at the petrol station."
                : "Arrived home."}
            </p>
          )}
          {!connection.connected && <p>Connecting to car services…</p>}
        </div>
        {offered && drive.canReroute && (
          <button
            type="button"
            className="following-primary"
            disabled={waiting || !connection.connected}
            onClick={() => {
              if (send({ type: "following.accept_detour" })) setWaiting(true);
            }}
          >
            Take the detour
          </button>
        )}
        {help && live && <p>Say “Alert my friend” with their first name.</p>}
        {help && (
          <p className="following-emergency">
            In an emergency, call <b>112</b>.
          </p>
        )}
        {voice.error && <p role="status">{voice.error}</p>}
      </section>
      <div
        className="following-display"
        role="img"
        aria-label="Rear radar and navigation map"
        ref={displayHost}
      />
      <div className="following-subtitles">
        {(live || voice.state === "connecting") && (
          <VoiceRibbon voice={voice} />
        )}
        <Subtitles voice={voice} />
      </div>
      <nav className="following-controls" aria-label="Drive controls">
        {live && (
          <>
            <button type="button" onClick={voice.toggleMute}>
              {voice.muted ? "Unmute" : "Mute"}
            </button>
            <button type="button" onClick={() => void voice.close()}>
              End voice call
            </button>
          </>
        )}
        {!drive.arrived && (
          <button type="button" onClick={() => setPaused(!paused)}>
            {paused ? "Resume" : "Pause"}
          </button>
        )}
        <button type="button" onClick={onQuit}>
          Title screen
        </button>
      </nav>
    </main>
  );
}
