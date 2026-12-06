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
      data-room={alert.firstName === "Mom" ? "house" : "flat"}
      aria-label={`Meanwhile at ${place.room}`}
    >
      <header className="friend-call-header">
        <p className="friend-call-kicker">Meanwhile</p>
        <h2>{place.room}</h2>
        <p>
          {place.distance} · You are <b>{alert.firstName}</b> now
        </p>
      </header>

      <FriendRoom who={alert.firstName} ringing={ringing} />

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

/** The ringing phone on a surface, glowing while it rings. */
function RingingPhone({
  x,
  y,
  ringing,
}: {
  x: number;
  y: number;
  ringing: boolean;
}) {
  return (
    <>
      {ringing && (
        <circle cx={x + 15} cy={y + 4} r="26" fill="#ffb547" opacity="0.18" />
      )}
      <g className={ringing ? "friend-room-buzz" : undefined}>
        <rect x={x} y={y} width="30" height="10" rx="2" fill="#11161a" />
        <rect
          x={x + 2}
          y={y + 1}
          width="26"
          height="7"
          rx="1.5"
          fill={ringing ? "#ffb547" : "#3a4248"}
        />
      </g>
    </>
  );
}

/**
 * Where the friend is when the alert arrives, so the cut clearly leaves the
 * garage: Anna's city flat, or Mom's house in the suburbs.
 */
function FriendRoom({ who, ringing }: { who: string; ringing: boolean }) {
  return who === "Mom" ? (
    <MomsHouse ringing={ringing} />
  ) : (
    <AnnasFlat ringing={ringing} />
  );
}

/** A young flat in the city: skyline, fairy lights, a desk and a laptop. */
function AnnasFlat({ ringing }: { ringing: boolean }) {
  const lit = [
    [236, 120],
    [262, 104],
    [264, 118],
    [292, 130],
    [312, 112],
    [338, 138],
    [352, 120],
    [248, 140],
  ];
  return (
    <svg
      className="friend-room"
      data-room="flat"
      viewBox="0 0 400 300"
      preserveAspectRatio="xMidYMid slice"
      aria-hidden="true"
    >
      <defs>
        <linearGradient id="flat-sky" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor="#141b3a" />
          <stop offset="1" stopColor="#3b2f5c" />
        </linearGradient>
        <radialGradient id="flat-screen" cx="0.3" cy="0.62" r="0.45">
          <stop offset="0" stopColor="#7fd8ff" stopOpacity="0.35" />
          <stop offset="1" stopColor="#7fd8ff" stopOpacity="0" />
        </radialGradient>
      </defs>
      {/* Cool painted wall and a dark wooden floor. */}
      <rect width="400" height="300" fill="#1d2233" />
      <rect y="220" width="400" height="80" fill="#2a2430" />
      {/* Floor-to-ceiling window with the city at night. */}
      <rect x="214" y="24" width="168" height="174" fill="url(#flat-sky)" />
      <path
        d="M214 198 V140 h16 v-30 h14 v40 h12 v-58 h18 v66 h14 v-40 h16 v48 h12 v-30 h20 v44 h14 v-20 h12 v58 Z"
        fill="#0b0f22"
      />
      {lit.map(([x, y]) => (
        <rect
          key={`${x}-${y}`}
          x={x}
          y={y}
          width="3"
          height="4"
          fill="#ffe08a"
        />
      ))}
      <rect
        x="214"
        y="24"
        width="168"
        height="174"
        fill="none"
        stroke="#0e1220"
        strokeWidth="6"
      />
      <line
        x1="298"
        y1="24"
        x2="298"
        y2="198"
        stroke="#0e1220"
        strokeWidth="4"
      />
      {/* Fairy lights draped across the wall. */}
      <path
        d="M10 62 Q 60 90 110 66 T 200 70"
        fill="none"
        stroke="#3a3f55"
        strokeWidth="1.5"
      />
      {[
        [22, 69],
        [44, 78],
        [66, 81],
        [88, 75],
        [110, 66],
        [134, 62],
        [156, 68],
        [178, 73],
      ].map(([x, y]) => (
        <circle key={`${x}-${y}`} cx={x} cy={y} r="2.6" fill="#ffd27a" />
      ))}
      {/* A poster. */}
      <rect x="22" y="100" width="44" height="58" fill="#e86a5b" />
      <circle cx="44" cy="124" r="12" fill="#f6c453" />
      <rect x="28" y="146" width="32" height="4" fill="#2a2430" />
      {/* Desk with a glowing laptop, a mug and the phone. */}
      <rect width="400" height="300" fill="url(#flat-screen)" />
      <rect x="20" y="196" width="190" height="8" rx="2" fill="#c9b79c" />
      <rect x="30" y="204" width="6" height="60" fill="#8d7c64" />
      <rect x="194" y="204" width="6" height="60" fill="#8d7c64" />
      <path d="M70 196 l8 -38 h66 l-8 38 Z" fill="#2c3340" />
      <path d="M75 192 l7 -30 h56 l-7 30 Z" fill="#7fd8ff" opacity="0.8" />
      <rect x="152" y="182" width="12" height="14" rx="2" fill="#f2efe8" />
      <RingingPhone x={170} y={186} ringing={ringing} />
      {/* A big plant by the window. */}
      <rect x="352" y="232" width="30" height="34" rx="4" fill="#d9cbb5" />
      {[
        "M367 234 q-30 -30 -18 -70 q14 20 18 70",
        "M367 234 q8 -48 30 -66 q4 30 -30 66",
        "M367 234 q-10 -40 4 -86 q12 40 -4 86",
      ].map((d) => (
        <path key={d} d={d} fill="#2f7a55" />
      ))}
    </svg>
  );
}

/** Mom's living room in the suburbs: wallpaper, curtains, photos and tea. */
function MomsHouse({ ringing }: { ringing: boolean }) {
  return (
    <svg
      className="friend-room"
      data-room="house"
      viewBox="0 0 400 300"
      preserveAspectRatio="xMidYMid slice"
      aria-hidden="true"
    >
      <defs>
        <pattern
          id="mom-paper"
          width="16"
          height="16"
          patternUnits="userSpaceOnUse"
        >
          <rect width="16" height="16" fill="#5b4632" />
          <rect width="8" height="16" fill="#634d37" />
          <circle cx="12" cy="8" r="1.4" fill="#7a6044" />
        </pattern>
        <radialGradient id="mom-lamp" cx="0.8" cy="0.36" r="0.55">
          <stop offset="0" stopColor="#ffc979" stopOpacity="0.6" />
          <stop offset="1" stopColor="#ffc979" stopOpacity="0" />
        </radialGradient>
      </defs>
      {/* Striped wallpaper, a dado rail and a patterned rug. */}
      <rect width="400" height="300" fill="url(#mom-paper)" />
      <rect y="176" width="400" height="6" fill="#3d2c1e" />
      <rect y="182" width="400" height="48" fill="#4a3624" />
      <rect y="230" width="400" height="70" fill="#3a2a1f" />
      <ellipse cx="200" cy="270" rx="170" ry="24" fill="#7a2f2a" />
      <ellipse
        cx="200"
        cy="270"
        rx="150"
        ry="17"
        fill="none"
        stroke="#d9a35b"
        strokeWidth="2"
        strokeDasharray="6 5"
      />
      {/* A window with a garden tree and the moon, framed by curtains. */}
      <rect x="40" y="40" width="108" height="104" fill="#16243a" />
      <circle cx="124" cy="62" r="10" fill="#f1e6c4" />
      <path
        d="M58 144 v-34 q-14 -6 -6 -22 q4 -18 26 -14 q18 -8 26 10 q14 8 2 24 q-8 6 -22 4 v32 Z"
        fill="#0c1520"
      />
      <rect
        x="40"
        y="40"
        width="108"
        height="104"
        fill="none"
        stroke="#e8dcc4"
        strokeWidth="5"
      />
      <line x1="94" y1="40" x2="94" y2="144" stroke="#e8dcc4" strokeWidth="3" />
      <path d="M30 30 h30 q-6 60 4 122 h-34 Z" fill="#8c3b34" />
      <path d="M158 30 h-30 q6 60 -4 122 h34 Z" fill="#8c3b34" />
      <rect x="24" y="26" width="140" height="6" rx="3" fill="#3d2c1e" />
      {/* Family photos and a wall clock. */}
      {(
        [
          [196, 56, 34, 42],
          [240, 48, 44, 32],
          [244, 88, 30, 38],
        ] as const
      ).map(([x, y, w, h]) => (
        <g key={`${x}-${y}`}>
          <rect x={x} y={y} width={w} height={h} fill="#c9a86a" />
          <rect
            x={x + 4}
            y={y + 4}
            width={w - 8}
            height={h - 8}
            fill="#8fa3a8"
          />
          <circle
            cx={x + w / 2}
            cy={y + h / 2}
            r={Math.min(w, h) / 6}
            fill="#e3c9a8"
          />
        </g>
      ))}
      <circle
        cx="330"
        cy="66"
        r="18"
        fill="#efe4cc"
        stroke="#3d2c1e"
        strokeWidth="3"
      />
      <path d="M330 66 v-11 M330 66 l8 4" stroke="#3d2c1e" strokeWidth="2" />
      {/* A bookshelf. */}
      <rect x="296" y="104" width="86" height="126" fill="#4a301d" />
      {[118, 152, 186].map((y) =>
        [0, 1, 2, 3, 4, 5].map((i) => (
          <rect
            key={`${y}-${i}`}
            x={302 + i * 13}
            y={y}
            width="10"
            height="28"
            fill={
              [
                "#7a3b2e",
                "#2f5d62",
                "#c9a86a",
                "#5c4a7a",
                "#8a6d3b",
                "#3f6b3a",
              ][(i + y) % 6]
            }
          />
        )),
      )}
      {/* Standing lamp, armchair with a knitted throw, side table and tea. */}
      <rect width="400" height="300" fill="url(#mom-lamp)" />
      <rect x="268" y="120" width="3" height="110" fill="#2a1d12" />
      <path d="M254 120 h30 l-6 -22 h-18 Z" fill="#f3d6a0" />
      <rect x="118" y="182" width="120" height="56" rx="16" fill="#6e5a3e" />
      <rect x="108" y="170" width="26" height="70" rx="10" fill="#7d6748" />
      <rect x="222" y="170" width="26" height="70" rx="10" fill="#7d6748" />
      <path
        d="M150 182 h50 v40 l-6 6 -6 -6 -6 6 -6 -6 -6 6 -6 -6 -6 6 -8 -6 Z"
        fill="#b84e3f"
      />
      <rect x="256" y="222" width="56" height="8" rx="2" fill="#5c3d24" />
      <rect x="264" y="230" width="6" height="34" fill="#4a301d" />
      <rect x="298" y="230" width="6" height="34" fill="#4a301d" />
      <path d="M262 222 v-10 h14 v10 Z" fill="#f2efe8" />
      <path
        d="M276 214 q6 0 4 5 h-4"
        fill="none"
        stroke="#f2efe8"
        strokeWidth="1.5"
      />
      <RingingPhone x={280} y={212} ringing={ringing} />
    </svg>
  );
}
