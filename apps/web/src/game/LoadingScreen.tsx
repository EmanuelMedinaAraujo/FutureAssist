import { useEffect, useRef, useState } from "react";
import { useLoadProgress } from "./loadProgress";

/**
 * The garage's loading veil: a progress bar over the downloads and shader
 * preparation, a time estimate, and once everything is ready a prompt to
 * press any key. The scene stays frozen until then.
 */
export function LoadingScreen({
  loaded,
  onBegin,
}: {
  loaded: boolean;
  onBegin: () => void;
}) {
  const { progress, loaded: items, total, active } = useLoadProgress();
  const started = useRef(performance.now());
  const [touch] = useState(
    () => window.matchMedia?.("(pointer: coarse)").matches ?? false,
  );
  const [now, setNow] = useState(() => performance.now());
  useEffect(() => {
    if (loaded) return;
    const timer = window.setInterval(() => setNow(performance.now()), 250);
    return () => window.clearInterval(timer);
  }, [loaded]);

  // Downloads are most of the wait; the last step compiles the shaders.
  const downloading = active || progress < 100 || total === 0;
  const fraction = loaded
    ? 1
    : downloading
      ? Math.min(0.9, (progress / 100) * 0.9)
      : 0.94;
  const elapsed = (now - started.current) / 1000;
  const estimate =
    fraction > 0.08 && elapsed > 1
      ? Math.max(1, Math.ceil((elapsed * (1 - fraction)) / fraction))
      : undefined;

  useEffect(() => {
    if (!loaded) return;
    function begin(event: Event) {
      // The key that starts the scene must not also skip or steer it.
      event.preventDefault();
      event.stopImmediatePropagation();
      onBegin();
    }
    window.addEventListener("keydown", begin, { capture: true, once: true });
    window.addEventListener("pointerdown", begin, {
      capture: true,
      once: true,
    });
    return () => {
      window.removeEventListener("keydown", begin, { capture: true });
      window.removeEventListener("pointerdown", begin, { capture: true });
    };
  }, [loaded, onBegin]);

  const step = loaded
    ? "Ready"
    : downloading
      ? total > 0
        ? `Loading the garage and the car: ${items} of ${total}`
        : "Loading the garage and the car"
      : "Preparing the scene";

  return (
    <div className="game-loading" data-loaded={loaded}>
      <div className="loading-card">
        <p className="loading-sign">Level B2</p>
        <div
          className="loading-bar"
          role="progressbar"
          aria-label="Loading the garage"
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={Math.round(fraction * 100)}
        >
          <span style={{ width: `${fraction * 100}%` }} />
        </div>
        <div className="loading-meta">
          <span>{step}</span>
          <span>
            {loaded
              ? "100%"
              : estimate !== undefined
                ? `about ${estimate} s left`
                : "estimating…"}
          </span>
        </div>
        {loaded && (
          <p className="loading-start" role="status">
            {touch ? "Tap to start" : "Press any key to start"}
          </p>
        )}
      </div>
    </div>
  );
}
