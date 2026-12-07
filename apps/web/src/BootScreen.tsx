import type {
  PreflightCheck,
  PreflightStatus,
  VoicePreflightResponse,
  VoiceProviderName,
  VoiceProviderOption,
} from "@night-companion/shared";
import { useEffect, useState } from "react";

type CheckState = { status: PreflightStatus | "checking"; hint: string };
type ServerChecks = Record<PreflightCheck["id"], CheckState>;

export type BootVoice = {
  provider?: VoiceProviderName;
  microphone: boolean;
  voice: boolean;
};

const providerLabels: Record<VoiceProviderName, string> = {
  gemini: "Gemini Live",
  elevenlabs: "ElevenLabs",
  "gpt-live": "GPT Live",
  openai: "OpenAI Realtime",
};
const providerKeys: Record<VoiceProviderName, string> = {
  gemini: "GEMINI_API_KEY",
  elevenlabs: "ELEVENLABS_API_KEY",
  "gpt-live": "OPENAI_API_KEY",
  openai: "OPENAI_API_KEY",
};

function preflightUrl(provider?: VoiceProviderName) {
  return provider ? `/api/preflight?provider=${provider}` : "/api/preflight";
}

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
  provider,
  unlockAudio,
}: {
  onDone: (checked: BootVoice) => void;
  provider?: VoiceProviderName;
  unlockAudio: () => void;
}) {
  const [checks, setChecks] = useState(INITIAL_CHECKS);
  const [checking, setChecking] = useState(true);
  const [checkedProvider, setCheckedProvider] = useState(provider);
  const [mic, setMic] = useState<CheckState>({
    status: "pending",
    hint: "Allow access so the assistant can hear you.",
  });

  useEffect(() => {
    if (!checking) return;
    const controller = new AbortController();
    const signal = AbortSignal.any([
      controller.signal,
      AbortSignal.timeout(35_000),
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

        const response = await fetch(preflightUrl(provider), {
          signal,
          cache: "no-store",
        });
        if (!response.ok) throw new Error("Preflight failed");
        const preflight: VoicePreflightResponse = await response.json();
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
          setCheckedProvider(preflight.provider);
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
  }, [checking, provider]);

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
                  onDone({
                    provider: checkedProvider,
                    voice: false,
                    microphone: mic.status === "ok",
                  });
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
                onClick={() =>
                  onDone({
                    provider: checkedProvider,
                    voice: true,
                    microphone: true,
                  })
                }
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

/** Step two: the title and how to play. */
export function TitleScreen({
  checked,
  onRecheck,
  onStart,
}: {
  checked: BootVoice;
  onRecheck: (provider?: VoiceProviderName) => void;
  onStart: (provider: VoiceProviderName, voice: boolean) => void;
}) {
  const [options, setOptions] = useState<VoiceProviderOption[]>([]);
  const [provider, setProvider] = useState(checked.provider);
  const [status, setStatus] = useState<{
    provider: VoiceProviderName;
    ready: boolean;
    hint: string;
  }>();
  const [catalogError, setCatalogError] = useState(false);

  useEffect(() => {
    const controller = new AbortController();
    void fetch("/api/voice/providers", {
      signal: AbortSignal.any([controller.signal, AbortSignal.timeout(5000)]),
      cache: "no-store",
    })
      .then(async (response) => {
        if (!response.ok) throw new Error("Could not load voice models.");
        const catalog: Pick<VoicePreflightResponse, "providers" | "provider"> =
          await response.json();
        setOptions(catalog.providers);
        setProvider((current) => current ?? catalog.provider);
      })
      .catch(() => {
        if (!controller.signal.aborted) setCatalogError(true);
      });
    return () => controller.abort();
  }, []);

  useEffect(() => {
    if (!provider || provider === checked.provider) return;
    const controller = new AbortController();
    void fetch(preflightUrl(provider), {
      signal: AbortSignal.any([controller.signal, AbortSignal.timeout(35_000)]),
      cache: "no-store",
    })
      .then(async (response) => {
        if (!response.ok) throw new Error("Voice check failed.");
        const result: VoicePreflightResponse = await response.json();
        const issue = result.checks.find((check) => check.status !== "ok");
        if (!controller.signal.aborted)
          setStatus({ provider, ready: !issue, hint: issue?.hint ?? "Ready" });
      })
      .catch(() => {
        if (!controller.signal.aborted)
          setStatus({
            provider,
            ready: false,
            hint: "Could not check this model. Run the system check again.",
          });
      });
    return () => controller.abort();
  }, [provider, checked.provider]);

  const selected = options.find(({ id }) => id === provider);
  const missingKeys = [
    ...new Set(
      options
        .filter((option) => !option.configured)
        .map(({ id }) => providerKeys[id]),
    ),
  ];
  const usingChecked = provider === checked.provider;
  const waiting = !usingChecked && status?.provider !== provider;
  const voice =
    checked.microphone &&
    (usingChecked
      ? checked.voice
      : status?.provider === provider && status?.ready);
  const hint = waiting
    ? "Checking voice access…"
    : usingChecked
      ? voice
        ? "Ready"
        : "Voice is off"
      : voice
        ? "Ready"
        : status?.ready
          ? "Allow microphone access to use this model."
          : status?.hint;

  return (
    <main className="boot-screen">
      <section className="boot-content" data-step="title">
        <h1 className="boot-sign">
          <span>Night</span> <span>Companion</span>
        </h1>
        <p className="boot-lede">
          23:47, level B2 of the Altstadt garage, nobody around. Mara stays on
          the line from your bay to the lift.
        </p>
        <ol className="boot-howto">
          <li>
            <span className="boot-step" aria-hidden="true">
              1
            </span>
            <p>
              <b>Park.</b> While the car reverses into the bay, Mara offers to
              stay on the line. Say <q>Yes, please</q>.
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
              friend. Your own words work too.
            </p>
          </li>
        </ol>
        <div className="boot-provider">
          <label htmlFor="voice-provider">Voice model</label>
          <select
            id="voice-provider"
            value={provider ?? ""}
            disabled={!options.length}
            aria-describedby="voice-provider-status"
            onChange={(event) => {
              const next = options.find(({ id }) => id === event.target.value);
              if (!next) return;
              setStatus(undefined);
              setProvider(next.id);
            }}
          >
            {!options.length && (
              <option value={provider ?? ""}>
                {provider ? providerLabels[provider] : "Loading voice models…"}
              </option>
            )}
            {options.map(({ id, model, configured }) => (
              <option key={id} value={id} disabled={!configured}>
                {providerLabels[id]}
                {id === "elevenlabs"
                  ? model.endsWith("_max")
                    ? " Max"
                    : " Mini"
                  : ""}
                {configured ? "" : " · Setup required"}
              </option>
            ))}
          </select>
          <p id="voice-provider-status" role="status">
            {catalogError
              ? "Voice models could not be loaded."
              : [selected?.model, hint].filter(Boolean).join(" · ")}
          </p>
          {missingKeys.length > 0 && (
            <p>
              Add <code>{missingKeys.join(", ")}</code> to{" "}
              <code>.env.local</code>, then restart the app to enable the other
              models.
            </p>
          )}
        </div>
        <div className="boot-start">
          <button
            className="button primary-button"
            type="button"
            disabled={!provider || waiting}
            onClick={() => {
              if (provider) onStart(provider, Boolean(voice));
            }}
          >
            Start
          </button>
          {!voice && !waiting && (
            <p>
              Voice is off.{" "}
              <button
                className="link-button"
                type="button"
                onClick={() => onRecheck(provider)}
              >
                Run the system check again
              </button>
            </p>
          )}
        </div>
      </section>
    </main>
  );
}
