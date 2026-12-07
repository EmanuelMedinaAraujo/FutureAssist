import type {
  CompanionSettings,
  FriendAlert,
  SessionSnapshot,
} from "@night-companion/shared";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { voiceLevels } from "../voice/levels";
import type { VoiceControls } from "../voice/useVoice";
import {
  clearShot,
  enlargeShot,
  useCameraShot,
  useShotEnlarged,
} from "./cameraShots";
import type { Game } from "./game";
import { DRIVE, DRIVE_SECONDS, elevator } from "./layout";

/* ---------------------------------------------------------- park assist */

/** What the automatic parking is doing while the car drives itself in. */
export function parkAssistStatus(game: Game) {
  if (game.phase === "intro") {
    const t = game.introTime;
    const step =
      t < DRIVE.forward
        ? "Searching for a space…"
        : t < DRIVE.forward + DRIVE.stop
          ? "Space E5 found"
          : "Reversing into E5";
    return { step, progress: (t / DRIVE_SECONDS) * 0.9, done: false };
  }
  if (game.phase === "parked")
    return game.canExit
      ? { step: "Parked in E5", progress: 1, done: true }
      : { step: "Securing the car…", progress: 0.95, done: false };
}

/** The automatic parking shows its progress until the car is secured. */
export function ParkAssist({ game }: { game: Game }) {
  const [, tick] = useState(0);
  const [doneAt, setDoneAt] = useState<number>();
  useEffect(() => {
    const timer = window.setInterval(() => tick((n) => n + 1), 120);
    return () => window.clearInterval(timer);
  }, []);
  const status = parkAssistStatus(game);
  useEffect(() => {
    setDoneAt(status?.done ? performance.now() : undefined);
  }, [status?.done]);
  if (!status) return null;
  if (status.done && doneAt !== undefined && performance.now() - doneAt > 2500)
    return null;
  return (
    <section
      className="park-assist"
      data-done={status.done}
      aria-label="Park assist"
    >
      <span className="park-assist-icon" aria-hidden="true">
        P
      </span>
      <div>
        <p className="park-assist-title">Park assist</p>
        <p className="park-assist-step" role="status">
          {status.step}
        </p>
        {!status.done && (
          <p className="park-assist-hint">
            Stay seated until parking is complete.
          </p>
        )}
        <span className="park-assist-bar" aria-hidden="true">
          <span style={{ width: `${Math.round(status.progress * 100)}%` }} />
        </span>
      </div>
    </section>
  );
}

/* --------------------------------------------------------------- radar */

/** Rotating minimap: what the car's four surround cameras currently see. */
export function Radar({ game }: { game: Game }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    let id = 0;
    const draw = () => {
      id = requestAnimationFrame(draw);
      const c = canvas.current?.getContext("2d");
      if (!c || !canvas.current) return;
      const size = canvas.current.width;
      const r = size / 2;
      const range = 26;
      const k = r / range;
      const onFoot = game.phase !== "intro" && game.phase !== "parked";
      const me = onFoot ? game.world.lena : game.world.car;
      const heading = onFoot ? game.world.lena.heading : game.carHeading;
      c.clearRect(0, 0, size, size);
      c.save();
      c.beginPath();
      c.arc(r, r, r - 2, 0, Math.PI * 2);
      c.clip();
      c.fillStyle = "rgba(10,16,20,0.82)";
      c.fillRect(0, 0, size, size);
      c.translate(r, r);
      c.rotate(-heading);
      const to = (x: number, z: number): [number, number] => [
        (x - me.x) * k,
        (z - me.z) * k,
      ];
      // Garage outline and aisle.
      c.strokeStyle = "rgba(180,200,210,0.25)";
      c.lineWidth = 2;
      const [gx, gz] = to(-10.6, -19.2);
      c.strokeRect(gx, gz, 21.2 * k, 49.2 * k);
      c.fillStyle = "rgba(120,140,150,0.12)";
      const [ax, az] = to(-3.4, -19.2);
      c.fillRect(ax, az, 6.8 * k, 49.2 * k);
      // Camera coverage around the parked car.
      const [cx, cz] = to(game.world.car.x, game.world.car.z);
      c.fillStyle = "rgba(238,243,245,0.06)";
      c.beginPath();
      c.arc(cx, cz, 30 * k, 0, Math.PI * 2);
      c.fill();
      c.fillStyle = "#eef3f5";
      c.save();
      c.translate(cx, cz);
      c.rotate(game.carHeading);
      c.fillRect(-0.95 * k, -2.3 * k, 1.9 * k, 4.6 * k);
      c.restore();
      // Lift blip.
      const [ex, ez] = to(elevator.x, elevator.z);
      c.fillStyle = "#ffcf3f";
      c.beginPath();
      c.arc(ex, ez, 7, 0, Math.PI * 2);
      c.fill();
      c.fillStyle = "#1a1a1a";
      c.font = '800 9px "Overpass Variable", sans-serif';
      c.textAlign = "center";
      c.textBaseline = "middle";
      c.save();
      c.translate(ex, ez);
      c.rotate(heading);
      c.fillText("L", 0, 0.5);
      c.restore();
      // People the cameras detect.
      const seen = new Map<string, boolean>();
      for (const d of game.detections)
        seen.set(d.trackId, (seen.get(d.trackId) ?? false) || d.approaching);
      for (const p of game.world.people) {
        if (!seen.has(p.id)) continue;
        const [px, pz] = to(p.x, p.z);
        const approaching = seen.get(p.id);
        c.fillStyle = approaching ? "#ff4b3e" : "#f0f0f0";
        c.beginPath();
        c.arc(px, pz, approaching ? 6 : 5, 0, Math.PI * 2);
        c.fill();
        if (approaching) {
          c.strokeStyle = "rgba(255,75,62,0.5)";
          c.lineWidth = 2;
          c.beginPath();
          c.arc(px, pz, 10 + ((performance.now() / 90) % 8), 0, Math.PI * 2);
          c.stroke();
        }
      }
      c.restore();
      // Player arrow stays centred and pointing up.
      c.fillStyle = "#ffffff";
      c.beginPath();
      c.moveTo(r, r - 9);
      c.lineTo(r + 6, r + 6);
      c.lineTo(r, r + 3);
      c.lineTo(r - 6, r + 6);
      c.closePath();
      c.fill();
      c.strokeStyle = "rgba(255,255,255,0.35)";
      c.lineWidth = 3;
      c.beginPath();
      c.arc(r, r, r - 2, 0, Math.PI * 2);
      c.stroke();
    };
    draw();
    return () => cancelAnimationFrame(id);
  }, [game]);
  return (
    <div
      className="hud-radar"
      role="img"
      aria-label="Radar: car surround cameras"
    >
      <canvas ref={canvas} width={200} height={200} />
      <span>Car cameras</span>
    </div>
  );
}

/* --------------------------------------------------------------- phone */

function useCallClock(session?: SessionSnapshot) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 500);
    return () => window.clearInterval(timer);
  }, []);
  if (!session?.startedAt) return "00:00";
  const s = Math.max(
    0,
    Math.floor(((session.endedAt ?? now) - session.startedAt) / 1000),
  );
  return `${String(Math.floor(s / 60)).padStart(2, "0")}:${String(s % 60).padStart(2, "0")}`;
}

const callStatus: Record<string, string> = {
  COMPANION_CAR: "On call · car speakers",
  COMPANION_PHONE: "On call",
  DROPPED: "Connection lost",
  ESCALATING: "Alerting your contacts",
  RESOLVED: "Contact reached you",
  ENDED_SAFE: "Arrived safely",
  ENDED_BY_USER: "Call ended",
};

/** How long a camera still stays on the phone. */
const SHOT_SECONDS = 25;

/** The latest car camera still, with the people it detected marked. */
function CameraCard() {
  const shot = useCameraShot();
  const [, tick] = useState(0);
  useEffect(() => {
    if (!shot) return;
    const timer = window.setTimeout(
      () => tick((n) => n + 1),
      SHOT_SECONDS * 1000 - (Date.now() - shot.takenAt),
    );
    return () => window.clearTimeout(timer);
  }, [shot]);
  const enlarged = useShotEnlarged();
  if (!shot || Date.now() - shot.takenAt > SHOT_SECONDS * 1000) return null;
  const count = shot.people.length;
  const name =
    shot.camera === "all" ? "all four cameras" : `${shot.camera} camera`;
  const alt = `Still from the car's ${name}${
    count ? `, ${count} ${count === 1 ? "person" : "people"} marked` : ""
  }`;
  return (
    <figure
      className="hud-phone-camera"
      data-reason={shot.reason}
      data-grid={shot.camera === "all"}
      aria-label={name}
    >
      <button
        type="button"
        className="hud-phone-camera-open"
        aria-label={`Enlarge ${name} still`}
        onClick={() => enlargeShot(true)}
      >
        <img src={shot.image} alt={alt} />
      </button>
      {enlarged &&
        createPortal(
          <button
            type="button"
            className="hud-camera-enlarged"
            aria-label="Close enlarged camera still"
            onClick={() => enlargeShot(false)}
          >
            <img src={shot.image} alt={alt} />
          </button>,
          document.body,
        )}
      <figcaption>
        {shot.camera === "all" ? (
          <span style={{ textTransform: "none" }}>All cameras</span>
        ) : (
          <span>{name}</span>
        )}
        {count
          ? ` · ${count} ${count === 1 ? "person" : "people"}, nearest ${Math.min(
              ...shot.people.map((p) => p.distance_m),
            )} m`
          : shot.showsYou || shot.camera === "all"
            ? ""
            : " · no one else in view"}
        {shot.showsYou && " · you’re in view"}
        <kbd className="hud-phone-camera-key">C</kbd>
        <button type="button" aria-label="Close camera" onClick={clearShot}>
          ✕
        </button>
      </figcaption>
    </figure>
  );
}

/** Mara calling Lena's phone: she picks up before the call moves there. */
function IncomingCall({ onAnswer }: { onAnswer: (accept: boolean) => void }) {
  return (
    <section className="hud-phone" data-ringing="true" aria-label="Phone">
      <div className="hud-phone-screen hud-phone-incoming">
        <div className="hud-phone-notch" />
        <p className="hud-phone-time">23:47</p>
        <p className="hud-phone-incoming-kicker">Incoming call</p>
        <div className="hud-phone-avatar hud-phone-incoming-avatar">M</div>
        <h2>Mara</h2>
        <p className="hud-phone-status" role="status">
          Night Companion is calling
        </p>
        <div className="hud-phone-incoming-buttons">
          <button
            type="button"
            className="decline"
            aria-label="Decline call"
            onClick={() => onAnswer(false)}
          >
            <span aria-hidden="true">✕</span>
            Decline <kbd>N</kbd>
          </button>
          <button
            type="button"
            className="answer"
            aria-label="Answer call"
            onClick={() => onAnswer(true)}
          >
            <span aria-hidden="true">✆</span>
            Answer <kbd>Y</kbd>
          </button>
        </div>
      </div>
    </section>
  );
}

/** The call's words, on the phone instead of across the screen. */
function PhoneTranscript({ voice }: { voice: VoiceControls }) {
  const list = useRef<HTMLOListElement>(null);
  const following = useRef(true);
  useEffect(() => {
    const pageHistory = (event: KeyboardEvent) => {
      const el = list.current;
      if (
        !el ||
        !document.pointerLockElement ||
        !["PageUp", "PageDown"].includes(event.key)
      )
        return;
      event.preventDefault();
      el.scrollTop += (event.key === "PageUp" ? -1 : 1) * el.clientHeight;
    };
    window.addEventListener("keydown", pageHistory);
    return () => window.removeEventListener("keydown", pageHistory);
  }, []);
  // biome-ignore lint/correctness/useExhaustiveDependencies: new or corrected turns can change scrollHeight without resizing the viewport
  useLayoutEffect(() => {
    const el = list.current;
    if (!el) return;
    const follow = () => {
      if (following.current) el.scrollTop = el.scrollHeight;
    };
    follow();
    const observer = new ResizeObserver(follow);
    observer.observe(el);
    return () => observer.disconnect();
  }, [voice.turns]);
  return (
    <ol
      className="hud-phone-transcript"
      aria-label="Conversation history"
      aria-live="polite"
      ref={list}
      // biome-ignore lint/a11y/noNoninteractiveTabindex: keyboard users can focus and scroll the transcript
      tabIndex={0}
      onScroll={({ currentTarget: el }) => {
        following.current =
          el.scrollHeight - el.scrollTop - el.clientHeight < 4;
      }}
      onKeyDown={(event) => {
        if (
          [
            "ArrowUp",
            "ArrowDown",
            "PageUp",
            "PageDown",
            "Home",
            "End",
            " ",
          ].includes(event.key)
        )
          event.stopPropagation();
      }}
    >
      {voice.turns.map((turn) =>
        turn.role === "agent" ? (
          <li key={turn.turnId} className="hud-sub-agent">
            <b>Mara</b> {turn.text}
          </li>
        ) : (
          <li key={turn.turnId} className="hud-sub-user" data-role="user">
            <b>You</b> {turn.text}
          </li>
        ),
      )}
    </ol>
  );
}

export function Phone({
  session,
  voice,
  settings,
  onAnswer,
  onCameras,
}: {
  session?: SessionSnapshot;
  voice: VoiceControls;
  settings?: CompanionSettings;
  onAnswer: (accept: boolean) => void;
  /** Puts all four car cameras on the phone. */
  onCameras: () => void;
}) {
  const clock = useCallClock(session);
  if (session?.ringing && session.endedAt === undefined)
    return <IncomingCall onAnswer={onAnswer} />;
  const live = voice.state === "listening" || voice.state === "speaking";
  const phrases = settings?.phrases;
  const contact =
    settings?.contacts.find((c) => c.enabled)?.firstName ?? "your friend";
  return (
    <section className="hud-phone" aria-label="Phone">
      <div className="hud-phone-screen">
        <div className="hud-phone-notch" />
        <p className="hud-phone-time">23:47</p>
        <header className="hud-phone-call">
          <div
            className="hud-phone-avatar"
            data-speaking={voice.state === "speaking"}
          >
            M
          </div>
          <div>
            <h2>Mara</h2>
            <p className="hud-phone-status" role="status">
              {(session && callStatus[session.state]) ?? "Calling…"}
            </p>
          </div>
          <p className="hud-phone-clock">{clock}</p>
        </header>
        {(live || voice.state === "connecting") && (
          <VoiceRibbon voice={voice} compact />
        )}
        <CameraCard />
        <button
          type="button"
          className="hud-phone-cameras"
          aria-label="Show all car cameras"
          onClick={onCameras}
        >
          Car cameras
          <kbd>K</kbd>
        </button>
        <PhoneTranscript voice={voice} />
        {phrases && (
          <div className="hud-phone-codes">
            <p>Secret phrases</p>
            <ul>
              <li>
                <q>{phrases.deterrent}</q>
                <span>flash lights &amp; horn</span>
              </li>
              <li>
                <q>{phrases.alertFriends}</q>
                <span>quietly alert {contact}</span>
              </li>
            </ul>
          </div>
        )}
        {(live ||
          voice.state === "connecting" ||
          session?.state === "DROPPED") && (
          <div className="hud-phone-buttons">
            {live && (
              <button
                type="button"
                aria-pressed={voice.muted}
                aria-label={voice.muted ? "Unmute" : "Mute"}
                onClick={voice.toggleMute}
              >
                {voice.muted ? "Unmute" : "Mute"}
                <kbd>M</kbd>
              </button>
            )}
            <button
              type="button"
              className="end"
              aria-label="End call"
              onClick={() => void voice.close()}
            >
              End call
              <kbd>H</kbd>
            </button>
          </div>
        )}
        {session?.state === "DROPPED" && (
          <div className="hud-phone-buttons">
            <button
              type="button"
              disabled={voice.state === "connecting"}
              onClick={() => void voice.start(true)}
            >
              {voice.state === "connecting" ? "Reconnecting…" : "Reconnect"}
            </button>
          </div>
        )}
      </div>
    </section>
  );
}

/* -------------------------------------------------------- voice ribbon */

/**
 * Mara's presence: one line of warm light across the bottom of the screen.
 * It swells with her real output level, carries a cooler trace of your
 * microphone, and runs a spark along itself while the call connects.
 */
export function VoiceRibbon({
  voice,
  compact = false,
}: {
  voice: VoiceControls;
  compact?: boolean;
}) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const stateRef = useRef(voice.state);
  stateRef.current = voice.state;
  const mutedRef = useRef(voice.muted);
  mutedRef.current = voice.muted;
  useEffect(() => {
    const still = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    let id = 0;
    let agent = 0;
    let user = 0;
    let last = 0;
    let idle = false;
    const draw = (now: number) => {
      id = requestAnimationFrame(draw);
      // 30 fps is plenty for a glow, and keeps the main thread free.
      if (now - last < 33) return;
      last = now;
      const el = canvas.current;
      const c = el?.getContext("2d");
      if (!el || !c) return;
      const w = el.width;
      const h = el.height;
      const mid = h / 2;
      const t = still ? 0 : now / 1000;
      const state = stateRef.current;
      agent += (voiceLevels.agent() - agent) * 0.35;
      user += ((mutedRef.current ? 0 : voiceLevels.user()) - user) * 0.35;
      const quiet = agent < 0.01 && user < 0.01 && state === "listening";
      // While nobody speaks the line only breathes: redraw it slowly.
      if (quiet && idle && Math.floor(now / 100) % 3) return;
      idle = quiet;
      c.clearRect(0, 0, w, h);
      const fade = (rgb: string, alpha: number) => {
        const g = c.createLinearGradient(0, 0, w, 0);
        g.addColorStop(0, `rgba(${rgb},0)`);
        g.addColorStop(0.5, `rgba(${rgb},${Math.min(1, alpha).toFixed(3)})`);
        g.addColorStop(1, `rgba(${rgb},0)`);
        return g;
      };
      const wave = (
        amp: number,
        freq: number,
        speed: number,
        rgb: string,
        alpha: number,
        width: number,
      ) => {
        c.beginPath();
        for (let x = 0; x <= w; x += 8) {
          const u = x / w;
          const envelope = Math.sin(Math.PI * u) ** 2;
          const y =
            mid +
            Math.sin(u * freq + t * speed) *
              Math.sin(u * freq * 0.37 - t * speed * 0.6) *
              amp *
              envelope;
          if (x === 0) c.moveTo(x, y);
          else c.lineTo(x, y);
        }
        // A wide faint stroke under a thin bright one reads as glow,
        // without the cost of canvas shadows.
        c.strokeStyle = fade(rgb, alpha * 0.2);
        c.lineWidth = width * 4;
        c.stroke();
        c.strokeStyle = fade(rgb, alpha);
        c.lineWidth = width;
        c.stroke();
      };
      const breathing = 0.5 + 0.5 * Math.sin(t * 1.6);
      const speaking = Math.max(agent, state === "speaking" ? 0.12 : 0);
      // Your voice: a cool, thin trace.
      if (user > 0.01) wave(user * mid * 0.9, 21, 7, "238,243,245", 0.8, 1.5);
      // Mara: warm, brighter and wider as she speaks.
      wave(
        2 + speaking * mid * 0.95,
        13,
        4.5,
        "255,181,71",
        0.5 + speaking * 0.5 + breathing * 0.1,
        2 + speaking * 2.5,
      );
      if (state === "connecting") {
        const x = ((t * 0.45) % 1) * w;
        const spark = c.createRadialGradient(x, mid, 0, x, mid, 30);
        spark.addColorStop(0, "rgba(255,214,150,0.95)");
        spark.addColorStop(1, "rgba(255,181,71,0)");
        c.fillStyle = spark;
        c.fillRect(x - 30, 0, 60, h);
      }
    };
    id = requestAnimationFrame(draw);
    return () => cancelAnimationFrame(id);
  }, []);
  return (
    <div
      className="hud-ribbon"
      data-compact={compact}
      data-state={voice.state}
      aria-hidden="true"
    >
      <canvas
        ref={canvas}
        width={compact ? 360 : 720}
        height={compact ? 48 : 54}
      />
    </div>
  );
}

/* ----------------------------------------------------------- subtitles */

export function Subtitles({ voice }: { voice: VoiceControls }) {
  const agent = [...voice.turns].reverse().find((t) => t.role === "agent");
  const user = [...voice.turns].reverse().find((t) => t.role === "user");
  const [fresh, setFresh] = useState(true);
  // Either side speaking brings the captions back for a while.
  const lastText = `${agent?.turnId}:${agent?.text}|${user?.turnId}:${user?.text}`;
  // biome-ignore lint/correctness/useExhaustiveDependencies: show captions again whenever either latest line changes
  useEffect(() => {
    setFresh(true);
    const timer = window.setTimeout(() => setFresh(false), 9000);
    return () => window.clearTimeout(timer);
  }, [lastText]);
  return (
    <div className="hud-subtitles" aria-live="polite">
      {agent && fresh && (
        <p className="hud-sub-agent">
          <b>Mara:</b> {agent.text}
        </p>
      )}
      {user && fresh && (
        <p className="hud-sub-user" data-role="user">
          <b>You:</b> {user.text}
        </p>
      )}
    </div>
  );
}

/* ------------------------------------------------------- notifications */

export function Notifications({
  voice,
  alerts,
}: {
  voice: VoiceControls;
  alerts: FriendAlert[];
}) {
  const items = [
    ...voice.effects.map((e) => ({ id: e.id, text: e.label, tone: "car" })),
    ...alerts.map((a) => ({
      id: `${a.id}:${a.status}`,
      text: `${a.firstName}: ${
        {
          ringing: "alert sent, ringing…",
          acknowledged: "on it ✓",
          declined: "declined",
          timed_out: "no answer, trying next contact",
          cancelled: "alert closed",
        }[a.status]
      }`,
      tone: "friend",
    })),
    ...(voice.toast ? [{ id: "toast", text: voice.toast, tone: "info" }] : []),
    ...(voice.cameraAlert
      ? [{ id: "camera", text: voice.cameraAlert, tone: "info" }]
      : []),
  ].slice(-4);
  if (!items.length) return null;
  return (
    <ul className="hud-notes">
      {items.map((item) => (
        <li key={item.id} data-tone={item.tone} role="status">
          {item.text}
        </li>
      ))}
    </ul>
  );
}

/* ------------------------------------------------------------- prompts */

export function KeyPrompt({
  keys,
  children,
}: {
  keys: string[];
  children: React.ReactNode;
}) {
  return (
    <div className="hud-prompt">
      {keys.map((k) => (
        <kbd key={k}>{k}</kbd>
      ))}
      <span>{children}</span>
    </div>
  );
}
