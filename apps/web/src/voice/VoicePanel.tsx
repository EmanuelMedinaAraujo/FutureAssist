import { agentConfig } from "@night-companion/shared";
import type { VoiceControls } from "./useVoice";

const STATE_LABELS = {
  idle: "Ready to talk",
  connecting: "Connecting",
  listening: "Listening",
  speaking: "Mara is speaking",
  ended: "Call ended",
};

export function VoicePanel({
  voice,
  offering,
}: {
  voice: VoiceControls;
  offering?: boolean;
}) {
  const live = voice.state === "listening" || voice.state === "speaking";
  const canStart = voice.state === "idle" || voice.state === "ended";

  return (
    <div className="voice-panel" data-state={voice.state}>
      <div className="voice-controls">
        <div className="voice-orb" aria-hidden="true">
          <span className="voice-orb-core" />
        </div>
        <p className="voice-state" role="status">
          {voice.muted && live ? "Microphone muted" : STATE_LABELS[voice.state]}
        </p>
        <div className="voice-buttons">
          {canStart ? (
            <button
              type="button"
              className="button primary-button"
              onClick={() => void voice.start()}
            >
              Talk to {agentConfig.name}
            </button>
          ) : (
            <>
              <button
                type="button"
                className="button secondary-button"
                disabled={!live}
                aria-pressed={voice.muted}
                onClick={voice.toggleMute}
              >
                {voice.muted ? "Unmute" : "Mute"}
              </button>
              {!offering && (
                <button
                  type="button"
                  className="button secondary-button end-button"
                  onClick={() => void voice.close()}
                >
                  End call
                </button>
              )}
            </>
          )}
        </div>
        {voice.error && (
          <p className="voice-error" role="alert">
            {voice.error}
          </p>
        )}
        {voice.effects.map((effect) => (
          <p className="vehicle-effect" key={effect.id} role="status">
            {effect.label}
          </p>
        ))}
      </div>
      <section className="transcript" aria-labelledby="transcript-heading">
        <h3 id="transcript-heading">Live transcript</h3>
        <ol aria-live="polite">
          {voice.turns.map((turn) => (
            <li key={turn.turnId} data-role={turn.role}>
              <strong>{turn.role === "user" ? "You" : agentConfig.name}</strong>
              <p>{turn.text}</p>
            </li>
          ))}
        </ol>
      </section>
      {voice.toast && (
        <div className="voice-toast" role="status">
          {voice.toast}
        </div>
      )}
    </div>
  );
}
