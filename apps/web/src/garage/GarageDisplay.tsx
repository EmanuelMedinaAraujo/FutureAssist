import { lazy, Suspense, useEffect, useRef, useState } from "react";
import { distance, elevator } from "./perception";
import type { GarageControls } from "./useGarage";

const Scene = lazy(() => import("./Scene").then((m) => ({ default: m.Scene })));
export function GarageDisplay({
  garage,
  drawerOpen,
}: {
  garage: GarageControls;
  drawerOpen: boolean;
}) {
  const viewport = useRef<HTMLDivElement>(null);
  const free = garage.player.mode === "free";
  useEffect(() => {
    if (free && !drawerOpen) viewport.current?.focus();
  }, [free, drawerOpen]);
  const [top, setTop] = useState(false);
  const { player } = garage,
    { signals } = player;
  const guard =
    garage.session?.state === "GUARD_MODE" ||
    garage.session?.state === "OFFERED";
  const assessment = garage.session?.guard;
  useEffect(() => {
    if (guard) setTop(true);
  }, [guard]);
  const landmark = Math.round(distance(player.world.lena, elevator));
  return (
    <section className="surround" aria-label="Garage surround view">
      <div className="scene-bar">
        <div>
          <p className="overline">Surround cameras</p>
          <h2>Garage overview</h2>
        </div>
        <fieldset className="segmented" aria-label="Camera view">
          {["Orbit", "Top-down"].map((label, i) => (
            <button
              type="button"
              aria-pressed={top === (i === 1)}
              onClick={() => setTop(i === 1)}
              key={label}
            >
              {label}
            </button>
          ))}
        </fieldset>
      </div>
      {guard && assessment && (
        <div className="guard-banner">
          <div className="guard-header">
            <h3>Guard mode</h3>
            <span className="guard-score">
              Dark &amp; alone · {assessment.score}/100
            </span>
          </div>
          <dl className="guard-factors">
            {assessment.factors.map(({ label, value, points, weight }) => (
              <div key={label} title={`${points} of ${weight} points`}>
                <dt>{label}</dt>
                <dd>{value}</dd>
              </div>
            ))}
          </dl>
        </div>
      )}
      <div
        ref={viewport}
        className="viewport"
        role="application"
        aria-label={
          player.mode === "free"
            ? "Garage walk area. Use W A S D to move."
            : "Garage model. Drag to orbit and scroll to zoom."
        }
        // biome-ignore lint/a11y/noNoninteractiveTabindex: keyboard-operated 3D walk area
        tabIndex={0}
        data-free={player.mode === "free"}
        onKeyDown={(e) => {
          const key = e.key.toLowerCase();
          if (player.mode === "free" && ["w", "a", "s", "d"].includes(key)) {
            e.preventDefault();
            e.stopPropagation();
            player.keys.add(key);
          }
        }}
        onKeyUp={(e) => {
          player.keys.delete(e.key.toLowerCase());
        }}
        onBlur={() => player.keys.clear()}
      >
        <Suspense fallback={<p className="scene-error">Preparing garage…</p>}>
          <Scene player={player} top={top} />
        </Suspense>
        <div className="level-chip">
          <b>B2</b>
          <span>Underground garage</span>
        </div>
        <div className="scene-legend">
          <span className="legend-dot" />
          Lena <span className="route-line" /> Elevator route
        </div>
      </div>
      <div className="scene-metrics">
        <div>
          <small>Ambient light</small>
          <strong>
            {signals.ambientLux} <em>lx</em>
          </strong>
        </div>
        <div>
          <small>People in view</small>
          <strong>
            {String(signals.exteriorPersonCount).padStart(2, "0")}
          </strong>
        </div>
        <div>
          <small>To elevator</small>
          <strong>
            {landmark} <em>m</em>
          </strong>
        </div>
      </div>
      <div className="scenario-status">
        <span>
          {player.mode === "free" ? "Free walk" : player.scenario.title}
        </span>
        <span>
          {player.mode === "free"
            ? "Focus view · WASD"
            : player.playing
              ? player.waitingForCompanion
                ? "Waiting for your reply"
                : "Playing"
              : player.time >= player.scenario.duration
                ? "Complete"
                : "Paused"}{" "}
          · {signals.gear}
        </span>
      </div>
    </section>
  );
}
