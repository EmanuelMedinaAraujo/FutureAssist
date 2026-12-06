import {
  liveFarewell,
  type VoiceProvider,
  type VoiceSession,
  type VoiceState,
} from "@night-companion/shared";
import { voiceLevels } from "./levels";

const QUIET_MS = 550;
const POLL_MS = 35;

function waitForIce(peer: RTCPeerConnection, signal: AbortSignal) {
  if (peer.iceGatheringState === "complete") return Promise.resolve();
  return new Promise<void>((resolve, reject) => {
    function cleanup() {
      signal.removeEventListener("abort", abort);
      peer.removeEventListener("icegatheringstatechange", change);
    }
    function abort() {
      cleanup();
      reject(signal.reason);
    }
    function change() {
      if (peer.iceGatheringState !== "complete") return;
      cleanup();
      resolve();
    }
    signal.addEventListener("abort", abort, { once: true });
    peer.addEventListener("icegatheringstatechange", change);
    if (signal.aborted) abort();
  });
}

export class GptLiveVoiceProvider implements VoiceProvider {
  private session?: VoiceSession;
  private life = new AbortController();
  private peer?: RTCPeerConnection;
  private mic?: MediaStream;
  private remote?: MediaStreamAudioSourceNode;
  private remoteElement?: HTMLAudioElement;
  private analyser?: AnalyserNode;
  private gain?: GainNode;
  private audio?: AudioContext;
  private ticker?: ReturnType<typeof setInterval>;
  private clip?: Promise<Blob | undefined>;
  private quiet?: () => void;
  private muted = false;
  private ending = false;
  private ready = false;
  private speaking = false;
  private lastSoundAt = -Infinity;
  private caption = "";
  private captionId = "";
  private pendingLatency?: { id: string; at: number };

  constructor(
    private readonly clientId: string,
    private readonly sharedAudio: AudioContext | null,
  ) {}

  async connect(session: VoiceSession) {
    if (session.credentials.provider !== "gpt-live")
      throw new Error("GPT-Live configuration required.");
    this.session = session;
    const signal = this.life.signal;

    try {
      const audio = this.sharedAudio ?? new AudioContext();
      this.audio = audio;
      await audio.resume();
      signal.throwIfAborted();
      const mic = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: true, noiseSuppression: true },
      });
      if (signal.aborted) {
        for (const track of mic.getTracks()) track.stop();
        return;
      }
      this.mic = mic;
      this.setMuted(this.muted);
      const peer = new RTCPeerConnection();
      this.peer = peer;
      for (const track of mic.getAudioTracks()) peer.addTrack(track, mic);
      peer.ontrack = ({ streams, track }) => {
        if (signal.aborted || this.remote) return;
        const stream = streams[0] ?? new MediaStream([track]);
        // Chromium needs an active media sink to feed some remote tracks
        // into Web Audio. Keep its element silent and render via the graph.
        const element = new Audio();
        element.volume = 0;
        element.srcObject = stream;
        this.remoteElement = element;
        void element.play().catch(() => undefined);
        this.remote = audio.createMediaStreamSource(stream);
        this.gain = audio.createGain();
        this.analyser = audio.createAnalyser();
        this.analyser.fftSize = 1024;
        this.remote
          .connect(this.gain)
          .connect(this.analyser)
          .connect(audio.destination);
        voiceLevels.attachOutput(this.analyser);
      };

      const channel = peer.createDataChannel("oai-events");
      const timeout = AbortSignal.any([signal, AbortSignal.timeout(22_000)]);
      const started = new Promise<void>((resolve, reject) => {
        const abort = () =>
          reject(new Error("GPT-Live did not confirm the call."));
        timeout.addEventListener("abort", abort, { once: true });
        channel.onmessage = ({ data }) => {
          if (signal.aborted || typeof data !== "string") return;
          let event: { type?: string; delta?: string };
          try {
            event = JSON.parse(data);
          } catch {
            return;
          }
          if (event?.type === "session.started") {
            timeout.removeEventListener("abort", abort);
            resolve();
          }
          if (
            event?.type === "session.output_transcript.delta" &&
            typeof event.delta === "string" &&
            !this.ending
          )
            this.updateCaption(event.delta);
          if (event?.type === "session.closed") this.transportLost();
        };
      });
      void started.catch(() => undefined);
      channel.onclose = () => this.transportLost();
      peer.onconnectionstatechange = () => {
        if (peer.connectionState === "failed") this.transportLost();
      };

      await peer.setLocalDescription(await peer.createOffer());
      await waitForIce(peer, timeout);
      const answer = await fetch("/api/voice/live", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          clientId: this.clientId,
          sdp: peer.localDescription?.sdp,
        }),
        signal: timeout,
      });
      if (!answer.ok) {
        const { error } = await answer.json().catch(() => ({}));
        throw new Error(
          typeof error === "string" ? error : "GPT-Live signaling failed.",
        );
      }
      const { sdp } = await answer.json();
      if (typeof sdp !== "string")
        throw new Error("GPT-Live returned no audio connection.");
      await peer.setRemoteDescription({ type: "answer", sdp });
      await started;
      timeout.throwIfAborted();
      this.ready = true;
      this.ticker = setInterval(() => this.samplePlayback(), POLL_MS);
      this.emitState("listening");
      this.clip = fetch("/api/voice/live/farewell", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ clientId: this.clientId }),
        signal: AbortSignal.any([signal, AbortSignal.timeout(10_000)]),
      })
        .then((response) => (response.ok ? response.blob() : undefined))
        .catch(() => undefined);
    } catch (error) {
      this.release();
      throw error;
    }
  }

  private updateCaption(delta: string) {
    const correction = Boolean(this.captionId);
    if (!this.captionId) this.captionId = crypto.randomUUID();
    this.caption = (this.caption + delta).slice(-4096);
    this.session?.onEvent({
      type: "agentTranscript",
      turnId: this.captionId,
      text: this.caption,
      correction,
    });
  }

  // This samples the actual browser playback graph after the remote track's
  // jitter buffer. It is an estimate for live audio, separate from clip ended.
  private samplePlayback() {
    const now = performance.now();
    if (voiceLevels.agent() > 0.012) {
      this.lastSoundAt = now;
      if (!this.speaking) {
        this.speaking = true;
        this.emitState("speaking");
        const pending = this.pendingLatency;
        if (pending && now - pending.at < 8000) {
          this.mark("turn-to-first-playback", {
            turn: pending.id,
            ms: now - pending.at,
          });
        }
        this.pendingLatency = undefined;
      }
    } else if (now - this.lastSoundAt >= QUIET_MS) {
      if (this.speaking) {
        this.speaking = false;
        this.caption = this.captionId = "";
        this.emitState("listening");
      }
      this.quiet?.();
    }
  }

  noteTurnEnd(id: string) {
    if (this.speaking) {
      this.mark("turn-overlaps-playback", { turn: id });
      this.pendingLatency = undefined;
    } else this.pendingLatency = { id, at: performance.now() };
  }

  async playFarewell() {
    if (this.ending) return;
    this.ending = true;
    this.setMuted(true);
    const signal = this.life.signal;
    const at = performance.now();
    let playedAt: number | undefined;
    const onset = (source: string) => {
      playedAt = performance.now();
      this.emitState("speaking");
      this.mark("farewell-playing", { source });
    };
    this.lastSoundAt = Math.max(this.lastSoundAt, at);
    this.mark("farewell-requested", {});
    await new Promise<void>((resolve, reject) => {
      const abort = () => {
        this.quiet = undefined;
        reject(signal.reason);
      };
      this.quiet = () => {
        this.quiet = undefined;
        signal.removeEventListener("abort", abort);
        resolve();
      };
      signal.addEventListener("abort", abort, { once: true });
      if (signal.aborted) abort();
    });

    if (this.gain) this.gain.gain.value = 0;
    clearInterval(this.ticker);
    const clip = await this.clip;
    signal.throwIfAborted();
    if (clip?.size) {
      const url = URL.createObjectURL(clip);
      try {
        await this.playClip(url, signal, onset);
      } catch {
        signal.throwIfAborted();
        await this.speakFallback(signal, onset);
      } finally {
        URL.revokeObjectURL(url);
      }
    } else await this.speakFallback(signal, onset);
    const now = performance.now();
    this.mark("farewell-drained", {
      ms: now - at,
      playbackMs: playedAt === undefined ? undefined : now - playedAt,
    });
  }

  private playClip(
    url: string,
    signal: AbortSignal,
    onset: (source: string) => void,
  ) {
    return new Promise<void>((resolve, reject) => {
      const clip = new Audio(url);
      const startup = setTimeout(fail, 3500);
      function cleanup() {
        clearTimeout(startup);
        signal.removeEventListener("abort", fail);
        clip.onplaying = clip.onended = clip.onerror = null;
        clip.pause();
        clip.removeAttribute("src");
      }
      function fail() {
        cleanup();
        reject(new Error("The farewell audio could not play."));
      }
      clip.onplaying = () => {
        clearTimeout(startup);
        onset("clip");
      };
      clip.onended = () => {
        cleanup();
        resolve();
      };
      clip.onerror = fail;
      signal.addEventListener("abort", fail, { once: true });
      if (signal.aborted) fail();
      else void clip.play().catch(fail);
    });
  }

  private speakFallback(signal: AbortSignal, onset: (source: string) => void) {
    return new Promise<void>((resolve, reject) => {
      const synth = globalThis.speechSynthesis;
      const voice = synth
        ?.getVoices()
        .find(({ localService, lang }) => localService && /^en\b/i.test(lang));
      if (!voice)
        return reject(new Error("The farewell audio is unavailable."));
      const utterance = new SpeechSynthesisUtterance(liveFarewell);
      utterance.voice = voice;
      const startup = setTimeout(fail, 3500);
      function cleanup() {
        clearTimeout(startup);
        signal.removeEventListener("abort", fail);
        utterance.onend = utterance.onerror = utterance.onstart = null;
      }
      function fail() {
        cleanup();
        synth.cancel();
        reject(new Error("The farewell audio could not play."));
      }
      utterance.onstart = () => {
        clearTimeout(startup);
        onset("local");
      };
      utterance.onend = () => {
        cleanup();
        resolve();
      };
      utterance.onerror = fail;
      signal.addEventListener("abort", fail, { once: true });
      if (signal.aborted) fail();
      else synth.speak(utterance);
    });
  }

  private mark(name: string, detail: Record<string, unknown>) {
    performance.mark(`gpt-live:${name}`, { detail });
  }

  private emitState(state: VoiceState, reason?: string) {
    this.session?.onEvent({ type: "state", state, reason });
  }

  private transportLost() {
    if (!this.ready || this.ending || this.life.signal.aborted) return;
    this.session?.onEvent({
      type: "error",
      message: "Mara’s GPT-Live voice connection closed.",
      recoverable: true,
    });
    void this.end("transport_lost");
  }

  private release() {
    this.life.abort();
    clearInterval(this.ticker);
    this.peer?.close();
    if (this.remoteElement) {
      this.remoteElement.pause();
      this.remoteElement.srcObject = null;
    }
    for (const track of this.mic?.getTracks() ?? []) track.stop();
    this.remote?.disconnect();
    this.gain?.disconnect();
    if (this.analyser) {
      voiceLevels.detachOutput(this.analyser);
      this.analyser.disconnect();
    }
    if (this.audio && this.audio !== this.sharedAudio)
      void this.audio.close().catch(() => undefined);
  }

  async end(reason = "user_request") {
    this.release();
    this.emitState("ended", reason);
    this.session = undefined;
  }

  setMuted(muted: boolean) {
    this.muted = muted;
    for (const track of this.mic?.getAudioTracks() ?? [])
      track.enabled = !muted;
  }

  // The trusted application socket drives scene updates and simulator actions.
  injectContext() {}
  async announce() {}
  async deliverSafetyNotice() {}
  async confirmVehicleAction() {}
}
