import type { FriendAlert } from "@night-companion/shared";
import { useEffect, useState } from "react";
import type { useConnection } from "../useConnection";

/** How long the server lets a contact's phone ring before trying the next. */
const RING_SECONDS = 15;
/** The answered or declined phone stays on screen for a moment. */
const LINGER_MS = 2800;

/** Where each demo contact is when the alert reaches them. */
const PLACES: Record<string, { room: string; distance: string }> = {
  Anna: { room: "Anna’s flat, Ehrenfeld", distance: "2.4 km away" },
  Mom: { room: "Mom’s house, Bonn", distance: "26 km away" },
};

type Shown = { alert: FriendAlert; since: number };

/**
 * When a friend is alerted, the screen splits: the garage keeps running on
 * the left, and the right half cuts to the friend's home, where the player
 * answers as that friend.
 */
export function useFriendCall(alerts: FriendAlert[]) {
  const [shown, setShown] = useState<Shown>();
  const ringing = alerts.findLast((alert) => alert.status === "ringing");
  const latest = alerts.at(-1);

  useEffect(() => {
    if (ringing) {
      setShown((previous) =>
        previous?.alert.id === ringing.id && previous.alert.status === "ringing"
          ? previous
          : { alert: ringing, since: Date.now() },
      );
      return;
    }
    if (!latest) {
      setShown(undefined);
      return;
    }
    // The last answer stays visible briefly, then the split closes.
    setShown((previous) =>
      previous && previous.alert.contactId === latest.contactId
        ? { alert: latest, since: previous.since }
        : previous,
    );
    const timer = window.setTimeout(() => setShown(undefined), LINGER_MS);
    return () => window.clearTimeout(timer);
  }, [ringing, latest]);

  return shown;
}

export function FriendCall({
  shown,
  connection,
}: {
  shown: Shown;
  connection: ReturnType<typeof useConnection>;
}) {
  const { alert } = shown;
  const place = PLACES[alert.firstName] ?? {
    room: `${alert.firstName}’s place`,
    distance: "across town",
  };
  const ringing = alert.status === "ringing";
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!ringing) return;
    const timer = window.setInterval(() => setNow(Date.now()), 200);
    return () => window.clearInterval(timer);
  }, [ringing]);
  const left = Math.max(
    0,
    RING_SECONDS - Math.floor((now - shown.since) / 1000),
  );

  const respond = (response: "acknowledged" | "declined") =>
    connection.send({ type: "escalation.response", id: alert.id, response });

  return (
    <section
      className="friend-call"
      data-status={alert.status}
      aria-label={`Meanwhile at ${place.room}`}
    >
      <header className="friend-call-header">
        <p className="friend-call-kicker">Meanwhile</p>
        <h2>{place.room}</h2>
        <p>
          {place.distance} · You are <b>{alert.firstName}</b> now
        </p>
      </header>

      <FriendRoom ringing={ringing} />

      <article className="friend-call-phone" aria-label="Phone">
        <p className="friend-call-app">Night Companion</p>
        <p className="friend-call-title">
          {alert.userName}’s walk needs attention
        </p>
        <p className="friend-call-where">
          {alert.location?.label ?? "Waiting for her location"}
        </p>
        {ringing ? (
          <>
            <div className="friend-call-actions">
              <button
                type="button"
                className="button primary-button"
                disabled={!connection.connected}
                onClick={() => respond("acknowledged")}
              >
                <kbd>F</kbd> I’m on it
              </button>
              <button
                type="button"
                className="button secondary-button"
                disabled={!connection.connected}
                onClick={() => respond("declined")}
              >
                <kbd>X</kbd> Can’t now
              </button>
            </div>
            <div className="friend-call-timer" aria-hidden="true">
              <span style={{ width: `${(left / RING_SECONDS) * 100}%` }} />
            </div>
            <p className="friend-call-hint">
              Rings for {left} s, then the next contact is tried.
            </p>
          </>
        ) : (
          <p className="friend-call-result" role="status">
            {alert.status === "acknowledged"
              ? `${alert.firstName} is on it ✓`
              : alert.status === "declined"
                ? `${alert.firstName} can’t help right now`
                : alert.status === "timed_out"
                  ? `${alert.firstName} didn’t pick up`
                  : "Alert closed"}
          </p>
        )}
      </article>
    </section>
  );
}

/** A quiet living room at night, so the cut clearly leaves the garage. */
function FriendRoom({ ringing }: { ringing: boolean }) {
  return (
    <svg
      className="friend-room"
      viewBox="0 0 400 300"
      preserveAspectRatio="xMidYMid slice"
      aria-hidden="true"
    >
      <defs>
        <radialGradient id="room-lamp" cx="0.22" cy="0.34" r="0.6">
          <stop offset="0" stopColor="#ffcf86" stopOpacity="0.55" />
          <stop offset="1" stopColor="#ffcf86" stopOpacity="0" />
        </radialGradient>
        <linearGradient id="room-sky" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor="#0d1b2e" />
          <stop offset="1" stopColor="#24324a" />
        </linearGradient>
      </defs>
      <rect width="400" height="300" fill="#2a2320" />
      <rect y="214" width="400" height="86" fill="#3a2d25" />
      {/* Window with the city at night. */}
      <rect
        x="226"
        y="40"
        width="140"
        height="120"
        rx="3"
        fill="url(#room-sky)"
      />
      <path
        d="M226 160 V128 h14 v-18 h12 v26 h10 v-34 h16 v40 h12 v-22 h14 v30 h12 v-16 h14 v26 h10 V160 Z"
        fill="#0a111c"
      />
      {[
        [244, 132],
        [270, 116],
        [272, 128],
        [300, 140],
        [318, 126],
        [342, 148],
      ].map(([x, y]) => (
        <rect
          key={`${x}-${y}`}
          x={x}
          y={y}
          width="3"
          height="3"
          fill="#ffd98a"
        />
      ))}
      <rect
        x="226"
        y="40"
        width="140"
        height="120"
        rx="3"
        fill="none"
        stroke="#5a4a3e"
        strokeWidth="6"
      />
      <line
        x1="296"
        y1="40"
        x2="296"
        y2="160"
        stroke="#5a4a3e"
        strokeWidth="4"
      />
      {/* Floor lamp and its glow. */}
      <rect width="400" height="300" fill="url(#room-lamp)" />
      <rect x="84" y="96" width="4" height="120" fill="#1c1714" />
      <path d="M66 96 h40 l-8 -26 h-24 Z" fill="#f3c98b" />
      {/* Sofa. */}
      <rect x="24" y="168" width="196" height="60" rx="14" fill="#5b3f36" />
      <rect x="36" y="146" width="172" height="40" rx="12" fill="#6b4a3f" />
      {/* Coffee table with the phone. */}
      <rect x="150" y="238" width="170" height="10" rx="3" fill="#7a5a43" />
      <rect x="160" y="248" width="8" height="34" fill="#5c4332" />
      <rect x="302" y="248" width="8" height="34" fill="#5c4332" />
      <g className={ringing ? "friend-room-buzz" : undefined}>
        <rect x="222" y="228" width="30" height="10" rx="2" fill="#11161a" />
        <rect
          x="224"
          y="229"
          width="26"
          height="7"
          rx="1.5"
          fill={ringing ? "#ffb547" : "#3a4248"}
        />
      </g>
      {ringing && (
        <circle cx="237" cy="232" r="26" fill="#ffb547" opacity="0.18" />
      )}
      <rect x="170" y="226" width="22" height="12" rx="2" fill="#d9cbb5" />
    </svg>
  );
}
