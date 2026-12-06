import type {
  CompanionSettings,
  FriendAlert,
  SessionSnapshot,
} from "@night-companion/shared";
import { useEffect, useRef, useState } from "react";
import { voiceLevels } from "../voice/levels";
import type { VoiceControls } from "../voice/useVoice";
import type { Game } from "./game";
import { elevator } from "./layout";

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
      const onFoot = game.phase === "walking" || game.phase === "exiting";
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
      c.fillStyle = "rgba(90,170,255,0.08)";
      c.beginPath();
      c.arc(cx, cz, 30 * k, 0, Math.PI * 2);
      c.fill();
      c.fillStyle = "#5aaaff";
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

const WAVE_DELAYS = [0, 0.08, 0.16, 0.24, 0.32, 0.4, 0.48, 0.56, 0.64];

export function Phone({
  session,
  voice,
  settings,
}: {
  session?: SessionSnapshot;
  voice: VoiceControls;
  settings?: CompanionSettings;
}) {
  const clock = useCallClock(session);
  const live = voice.state === "listening" || voice.state === "speaking";
  const phrases = settings?.phrases;
  const contact =
    settings?.contacts.find((c) => c.enabled)?.firstName ?? "your friend";
  return (
    <section className="hud-phone" aria-label="Phone">
      <div className="hud-phone-screen">
        <div className="hud-phone-notch" />
        <p className="hud-phone-time">23:47</p>
        <div
          className="hud-phone-avatar"
          data-speaking={voice.state === "speaking"}
        >
          M
        </div>
        <h2>Mara</h2>
        <p className="hud-phone-status" role="status">
          {(session && callStatus[session.state]) ?? "Calling…"}
        </p>
        <p className="hud-phone-clock">{clock}</p>
        <div
          className="hud-phone-wave"
          data-state={voice.state}
          aria-hidden="true"
        >
          {WAVE_DELAYS.map((delay) => (
            <span key={delay} style={{ animationDelay: `${delay}s` }} />
          ))}
        </div>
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
export function VoiceRibbon({ voice }: { voice: VoiceControls }) {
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
    const draw = (now: number) => {
      id = requestAnimationFrame(draw);
      const el = canvas.current;
      const c = el?.getContext("2d");
      if (!el || !c) return;
      const w = el.width;
      const h = el.height;
      const mid = h / 2;
      const t = still ? 0 : now / 1000;
      const state = stateRef.current;
      agent += (voiceLevels.agent() - agent) * 0.25;
      user += ((mutedRef.current ? 0 : voiceLevels.user()) - user) * 0.25;
      c.clearRect(0, 0, w, h);
      const wave = (
        amp: number,
        freq: number,
        speed: number,
        colour: string,
        width: number,
        blur: number,
      ) => {
        const fade = c.createLinearGradient(0, 0, w, 0);
        fade.addColorStop(0, "rgba(0,0,0,0)");
        fade.addColorStop(0.5, colour);
        fade.addColorStop(1, "rgba(0,0,0,0)");
        c.strokeStyle = fade;
        c.lineWidth = width;
        c.shadowColor = colour;
        c.shadowBlur = blur;
        c.beginPath();
        for (let x = 0; x <= w; x += 6) {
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
        c.stroke();
      };
      const breathing = 0.5 + 0.5 * Math.sin(t * 1.6);
      const speaking = Math.max(agent, state === "speaking" ? 0.12 : 0);
      // Your voice: a cool, thin trace.
      wave(user * mid * 0.9, 21, 7, "rgba(190,220,255,0.75)", 2, 6);
      // Mara: warm, brighter and wider as she speaks.
      wave(
        2 + speaking * mid * 0.95,
        13,
        4.5,
        `rgba(255,181,71,${0.45 + speaking * 0.55 + breathing * 0.1})`,
        2.5 + speaking * 3,
        10 + speaking * 22,
      );
      if (state === "connecting") {
        const x = ((t * 0.45) % 1) * w;
        const glow = c.createRadialGradient(x, mid, 0, x, mid, 40);
        glow.addColorStop(0, "rgba(255,214,150,0.95)");
        glow.addColorStop(1, "rgba(255,181,71,0)");
        c.shadowBlur = 0;
        c.fillStyle = glow;
        c.fillRect(x - 40, 0, 80, h);
      }
    };
    id = requestAnimationFrame(draw);
    return () => cancelAnimationFrame(id);
  }, []);
  return (
    <div className="hud-ribbon" data-state={voice.state} aria-hidden="true">
      <canvas ref={canvas} width={1200} height={90} />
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
