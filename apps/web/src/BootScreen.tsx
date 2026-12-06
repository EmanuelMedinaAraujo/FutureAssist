import type {
  PreflightCheck,
  PreflightResponse,
  PreflightStatus,
} from "@night-companion/shared";
import { useEffect, useState } from "react";
import type { Scenario } from "./App";

type CheckState = { status: PreflightStatus | "checking"; hint: string };
type ServerChecks = Record<PreflightCheck["id"], CheckState>;

const INITIAL_CHECKS: ServerChecks = {
  server: { status: "checking", hint: "Looking for the local server." },
  "voice-key": { status: "pending", hint: "Waiting for car services." },
  "assistant-agent": {
    status: "pending",
    hint: "Waiting for the voice key check.",
  },
};

const STATUS_LABELS: Record<CheckState["status"], string> = {
  checking: "Checking",
  ok: "Ready",
  warn: "Retry needed",
  error: "Action needed",
  pending: "Pending",
};

function CheckRow({ title, state }: { title: string; state: CheckState }) {
  const symbol = { checking: "", ok: "✓", error: "!", warn: "!", pending: "·" }[
    state.status
  ];
  return (
    <li className="check-row" data-status={state.status}>
      <span className="check-icon" aria-hidden="true">
        {symbol}
      </span>
      <div className="min-w-0">
        <p className="check-title">{title}</p>
        <p className="check-hint">{state.hint}</p>
      </div>
      <span className="check-status">{STATUS_LABELS[state.status]}</span>
    </li>
  );
}

const SCENARIOS: { id: Scenario; title: string; text: string }[] = [
  {
    id: "garage",
    title: "Arrive at the garage",
    text: "23:47, level B2, nobody around. Mara stays on the line from your bay to the lift.",
  },
  {
    id: "following",
    title: "Drive home: someone following",
    text: "The same car has been behind you for a while. Mara notices before you do.",
  },
];

function pause() {
  return new Promise<void>((resolve) => window.setTimeout(resolve, 240));
}

function microphoneHint(error: unknown): string {
  if (error instanceof DOMException) {
    if (error.name === "NotAllowedError")
      return "Allow microphone access in your browser’s site settings, then try again.";
    if (error.name === "NotFoundError")
      return "Connect a microphone, then try again.";
    if (error.name === "NotReadableError")
      return "Close apps using your microphone, then try again.";
  }
  return "Check your microphone and system permissions, then try again.";
}

/** Step one: make sure the server, the voice key and the microphone work. */
export function SystemCheck({
  onDone,
  unlockAudio,
}: {
  onDone: (voice: boolean) => void;
  unlockAudio: () => void;
}) {
  const [checks, setChecks] = useState(INITIAL_CHECKS);
  const [checking, setChecking] = useState(true);
  const [mic, setMic] = useState<CheckState>({
    status: "pending",
    hint: "Allow access so the assistant can hear you.",
  });

  useEffect(() => {
    if (!checking) return;
    const controller = new AbortController();
    const signal = AbortSignal.any([
      controller.signal,
      AbortSignal.timeout(8000),
    ]);

    async function checkServer() {
      let serverOnline = false;
      try {
        const health = await fetch("/api/health", {
          signal,
          cache: "no-store",
        });
        if (!health.ok || (await health.json()).ok !== true)
          throw new Error("Health check failed");
        await pause();
        if (controller.signal.aborted) return;
        serverOnline = true;
        setChecks({
          ...INITIAL_CHECKS,
          server: { status: "ok", hint: "Car services are online." },
          "voice-key": {
            status: "checking",
            hint: "Verifying access to your voice provider.",
          },
        });

        const response = await fetch("/api/preflight", {
          signal,
          cache: "no-store",
        });
        if (!response.ok) throw new Error("Preflight failed");
        const preflight: PreflightResponse = await response.json();
        const voiceKey = preflight.checks.find(
          (check) => check.id === "voice-key",
        );
        const agent = preflight.checks.find(
          (check) => check.id === "assistant-agent",
        );
        if (!voiceKey || !agent) throw new Error("Preflight checks missing");
        await pause();
        if (controller.signal.aborted) return;
        setChecks((previous) => ({
          ...previous,
          "voice-key": voiceKey,
          "assistant-agent": {
            status: "checking",
            hint: "Checking assistant availability.",
          },
        }));
        await pause();
        if (!controller.signal.aborted) {
          setChecks((previous) => ({ ...previous, "assistant-agent": agent }));
        }
      } catch {
        if (controller.signal.aborted) return;
        if (serverOnline) {
          setChecks((previous) => ({
            ...previous,
            "voice-key": {
              status: "error",
              hint: "Could not load the voice checks. Try again.",
            },
          }));
        } else {
          setChecks({
            ...INITIAL_CHECKS,
            server: {
              status: "error",
              hint: "Start the local server, then retry these checks.",
            },
          });
        }
      } finally {
        if (!controller.signal.aborted) setChecking(false);
      }
    }

    void checkServer();
    return () => controller.abort();
  }, [checking]);

  async function allowMicrophone() {
    if (!navigator.mediaDevices?.getUserMedia) {
      setMic({
        status: "error",
        hint: "Open this demo on localhost or over HTTPS to use your microphone.",
      });
      return;
    }

    setMic({
      status: "checking",
      hint: "Respond to the microphone prompt in your browser.",
    });
    try {
      unlockAudio();
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      for (const track of stream.getTracks()) track.stop();
      setMic({ status: "ok", hint: "Your browser granted microphone access." });
    } catch (error) {
      setMic({ status: "error", hint: microphoneHint(error) });
    }
  }

  const ready =
    !checking &&
    checks.server.status === "ok" &&
    checks["voice-key"].status === "ok" &&
    checks["assistant-agent"].status === "ok" &&
    mic.status === "ok";
  const canRetry =
    !checking &&
    (checks.server.status === "error" ||
      checks["voice-key"].status === "error" ||
      checks["voice-key"].status === "warn" ||
      checks["assistant-agent"].status === "error");

  return (
    <main className="boot-screen">
      <section className="boot-content" data-step="check">
        <p className="boot-kicker">Night Companion</p>
        <div className="boot-card">
          <h1>System check</h1>
          <ol className="checklist" aria-live="polite">
            <CheckRow
              title="Connecting to car services"
              state={checks.server}
            />
            <CheckRow title="Voice assistant key" state={checks["voice-key"]} />
            <CheckRow
              title="Assistant agent"
              state={checks["assistant-agent"]}
            />
            <CheckRow title="Microphone access" state={mic} />
          </ol>
          <div className="boot-actions">
            {checks.server.status === "ok" && !ready && (
              <button
                className="button secondary-button"
                type="button"
                onClick={() => {
                  unlockAudio();
                  onDone(false);
                }}
              >
                Play without voice
              </button>
            )}
            {canRetry && (
              <button
                className="button secondary-button"
                type="button"
                onClick={() => {
                  setChecks(INITIAL_CHECKS);
                  setChecking(true);
                }}
              >
                Retry checks
              </button>
            )}
            {mic.status !== "ok" && (
              <button
                className="button primary-button"
                type="button"
                onClick={allowMicrophone}
                disabled={mic.status === "checking"}
              >
                Allow microphone
              </button>
            )}
            {mic.status === "ok" && (
              <button
                className="button primary-button"
                type="button"
                onClick={() => onDone(true)}
                disabled={!ready}
              >
                Continue
              </button>
            )}
          </div>
        </div>
      </section>
    </main>
  );
}

/** Step two: the title, the scenario choice and how to play. */
export function TitleScreen({
  scenario,
  onScenario,
  voice,
  onRecheck,
  onStart,
}: {
  scenario: Scenario;
  onScenario: (scenario: Scenario) => void;
  voice: boolean;
  onRecheck: () => void;
  onStart: () => void;
}) {
  return (
    <main className="boot-screen">
      <section className="boot-content" data-step="title">
        <h1 className="boot-sign">
          <span>Night</span> <span>Companion</span>
        </h1>
        <fieldset className="boot-scenarios">
          <legend className="sr-only">Choose a scenario</legend>
          {SCENARIOS.map((option) => (
            <label
              key={option.id}
              className="boot-scenario"
              data-selected={scenario === option.id}
            >
              <input
                type="radio"
                name="scenario"
                value={option.id}
                checked={scenario === option.id}
                onChange={() => onScenario(option.id)}
              />
              <span className="boot-scenario-title">{option.title}</span>
              <span className="boot-scenario-text">{option.text}</span>
            </label>
          ))}
        </fieldset>
        {scenario === "garage" ? (
          <ol className="boot-howto">
            <li>
              <span className="boot-step" aria-hidden="true">
                1
              </span>
              <p>
                <b>Park.</b> When Mara offers to stay on the line, say{" "}
                <q>Yes, please</q>.
              </p>
            </li>
            <li>
              <span className="boot-step" aria-hidden="true">
                2
              </span>
              <p>
                <b>Walk to the lift.</b> <kbd>E</kbd> gets you out, <kbd>W</kbd>
                <kbd>A</kbd>
                <kbd>S</kbd>
                <kbd>D</kbd> walks, <kbd>V</kbd> switches the camera.
              </p>
            </li>
            <li>
              <span className="boot-step" aria-hidden="true">
                3
              </span>
              <p>
                <b>If something feels off,</b> say{" "}
                <q>I really want some cookies</q> to flash the lights and sound
                the horn, or <q>I’d love a cup of tea</q> to quietly alert a
                friend.
              </p>
            </li>
          </ol>
        ) : (
          <ol className="boot-howto">
            <li>
              <span className="boot-step" aria-hidden="true">
                1
              </span>
              <p>
                <b>Ride along.</b> The car drives you home through the old town.
                Its rear camera and radar watch the road behind.
              </p>
            </li>
            <li>
              <span className="boot-step" aria-hidden="true">
                2
              </span>
              <p>
                <b>Listen.</b> If the same car stays behind through several
                turns, Mara tells you calmly and offers a well-lit detour.
              </p>
            </li>
            <li>
              <span className="boot-step" aria-hidden="true">
                3
              </span>
              <p>
                <b>Decide.</b> Say <q>Take the detour</q>. If the car keeps
                following, Mara can alert a friend.
              </p>
            </li>
          </ol>
        )}
        <div className="boot-start">
          <button
            className="button primary-button"
            type="button"
            onClick={onStart}
          >
            Start
          </button>
          {!voice && (
            <p>
              Voice is off.{" "}
              <button className="link-button" type="button" onClick={onRecheck}>
                Run the system check again
              </button>
            </p>
          )}
        </div>
      </section>
    </main>
  );
}
