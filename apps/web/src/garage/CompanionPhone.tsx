import {
  isCompanionActive,
  type SessionSnapshot,
  type SessionState,
} from "@night-companion/shared";
import { useEffect, useState } from "react";
import type { VoiceControls } from "../voice/useVoice";
import { distance, elevator, type Point } from "./perception";
import type { GaragePlayer } from "./player";

function pin({ x, z }: Point) {
  return {
    left: `${((x + 23) / 46) * 100}%`,
    top: `${((z + 21) / 48) * 100}%`,
  };
}

function WalkMap({ player }: { player: GaragePlayer }) {
  const { car, lena, people } = player.world;
  const visible = new Set(
    player.detections.map((detection) => detection.trackId),
  );
  const metres = Math.round(distance(lena, elevator));
  return (
    <div
      className="phone-map"
      role="img"
      aria-label={`Garage map, ${metres} metres to elevator`}
    >
      <span className="phone-map-route" aria-hidden="true" />
      <span className="phone-map-elevator" style={pin(elevator)}>
        Elevator
      </span>
      <span className="phone-map-car" style={pin(car)} aria-hidden="true" />
      {people
        .filter(({ id }) => visible.has(id))
        .map((person) => (
          <span
            key={person.id}
            className="phone-map-person"
            style={pin(person)}
            aria-hidden="true"
          />
        ))}
      <span className="phone-map-user" style={pin(lena)} aria-hidden="true" />
      <span className="phone-map-distance" aria-hidden="true">
        {metres > 0 ? `${metres} m` : "At elevator"}
      </span>
    </div>
  );
}

function CallClock({
  startedAt,
  endedAt,
}: {
  startedAt: number;
  endedAt?: number;
}) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    if (endedAt !== undefined) return;
    const timer = window.setInterval(() => setNow(Date.now()), 500);
    return () => window.clearInterval(timer);
  }, [endedAt]);
  const seconds = Math.max(
    0,
    Math.floor(((endedAt ?? now) - startedAt) / 1000),
  );
  return (
    <time className="phone-timer">
      {String(Math.floor(seconds / 60)).padStart(2, "0")}:
      {String(seconds % 60).padStart(2, "0")}
    </time>
  );
}

const phoneStatuses: Partial<Record<SessionState, string>> = {
  COMPANION_PHONE: "Active call",
  DROPPED: "Connection lost",
  ESCALATING: "Safety follow-up",
  RESOLVED: "Follow-up complete",
  ENDED_SAFE: "Arrived safely",
  ENDED_BY_USER: "Call ended",
};

export function CompanionPhone({
  player,
  session,
  voice,
}: {
  player: GaragePlayer;
  session?: SessionSnapshot;
  voice: VoiceControls;
}) {
  const active = session?.onPhone && isCompanionActive(session.state);
  const voiceOpen = voice.state === "listening" || voice.state === "speaking";
  const followUp =
    session?.state === "ESCALATING" || session?.state === "RESOLVED";
  const title = session?.onPhone ? "Mara" : "Companion phone";
  const status = session?.onPhone
    ? (phoneStatuses[session.state] ?? "Standby")
    : "Standby";
  const ended =
    session?.state === "ENDED_SAFE" || session?.state === "ENDED_BY_USER";
  const lastCaption = voice.turns.at(-1);

  return (
    <section
      className="phone-frame"
      aria-labelledby="phone-title"
      data-call={session?.onPhone || undefined}
    >
      <div className="phone-screen">
        <div className="phone-camera" aria-hidden="true" />
        <p className="phone-time">
          {String(player.signals.hour).padStart(2, "0")}:00
        </p>
        <h2 id="phone-title">{title}</h2>
        <p
          className={session?.onPhone ? "phone-status" : "phone-standby"}
          role={session?.onPhone ? "status" : undefined}
        >
          {status}
        </p>
        {session?.onPhone && (
          <>
            {session.startedAt !== undefined && (active || ended) && (
              <CallClock
                key={session.sessionId}
                startedAt={session.startedAt}
                endedAt={session.endedAt}
              />
            )}
            <WalkMap player={player} />
            {(active || (followUp && voiceOpen)) && (
              <div className="phone-call-controls">
                {active && (
                  <button
                    type="button"
                    className="button primary-button phone-safe"
                    onClick={() => void voice.close("safe_arrival")}
                  >
                    I’m safe
                  </button>
                )}
                <button
                  type="button"
                  className="button secondary-button"
                  aria-pressed={voice.muted}
                  onClick={voice.toggleMute}
                >
                  {voice.muted ? "Unmute" : "Mute"}
                </button>
                <button
                  type="button"
                  className="button secondary-button"
                  onClick={() => void voice.close()}
                >
                  End
                </button>
              </div>
            )}
            {session.state === "DROPPED" && (
              <button
                type="button"
                className="button primary-button phone-safe"
                disabled={voice.state === "connecting"}
                onClick={() => void voice.start(true)}
              >
                {voice.state === "connecting"
                  ? "Reconnecting…"
                  : "Reconnect call"}
              </button>
            )}
            <section className="phone-captions" aria-label="Live captions">
              <h3>{ended ? "Last caption" : "Live captions"}</h3>
              <p aria-live="polite">
                {lastCaption ? (
                  <>
                    <b>{lastCaption.role === "user" ? "You" : "Mara"}</b>{" "}
                    {lastCaption.text}
                  </>
                ) : (
                  "Waiting for speech…"
                )}
              </p>
            </section>
          </>
        )}
        <div className="phone-home" aria-hidden="true" />
      </div>
    </section>
  );
}
