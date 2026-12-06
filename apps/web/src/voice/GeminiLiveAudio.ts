import captureUrl from "./gemini-capture.js?url&no-inline";
import { voiceLevels } from "./levels";

const JITTER_BUFFER_SECONDS = 0.06;
const PLAYBACK_RATE = 24000;

export interface MicFrame {
  pcm: ArrayBuffer;
  rms: number;
}

export interface GeminiLiveAudio {
  start(onFrame: (frame: MicFrame) => void): Promise<void>;
  setMuted(muted: boolean): void;
  play(base64: string): void;
  readonly playing: boolean;
  flush(): void;
  close(): Promise<void>;
}

export class WorkletGeminiLiveAudio implements GeminiLiveAudio {
  private context = new AudioContext();
  private capture?: AudioWorkletNode;
  private stream?: MediaStream;
  private muted = false;
  private closed = false;
  private sources = new Set<AudioBufferSourceNode>();
  private playbackEnd = 0;
  /** Playback goes through an analyser so the HUD can show Mara's voice. */
  private output = this.context.createAnalyser();

  constructor(private readonly onDrain: () => void) {
    this.output.fftSize = 512;
    this.output.connect(this.context.destination);
    voiceLevels.attachOutput(this.output);
  }

  async start(onFrame: (frame: MicFrame) => void) {
    await Promise.all([
      this.context.resume(),
      this.context.audioWorklet.addModule(captureUrl),
    ]);
    if (this.closed) return;
    const stream = await navigator.mediaDevices.getUserMedia({
      audio: {
        channelCount: 1,
        echoCancellation: true,
        noiseSuppression: true,
        autoGainControl: true,
      },
    });
    if (this.closed) {
      for (const track of stream.getTracks()) track.stop();
      return;
    }
    this.stream = stream;
    this.setMuted(this.muted);
    this.capture = new AudioWorkletNode(this.context, "gemini-capture", {
      channelCount: 1,
      channelCountMode: "explicit",
    });
    this.capture.port.onmessage = ({ data }: MessageEvent<MicFrame>) => {
      voiceLevels.setUser(this.muted ? 0 : data.rms);
      onFrame(data);
    };
    this.context.createMediaStreamSource(stream).connect(this.capture);
    // The processor writes no output. Connecting it keeps capture active.
    this.capture.connect(this.context.destination);
  }

  setMuted(muted: boolean) {
    this.muted = muted;
    for (const track of this.stream?.getAudioTracks() ?? [])
      track.enabled = !muted;
  }

  get playing() {
    return this.sources.size > 0;
  }

  play(base64: string) {
    const bytes = Uint8Array.from(atob(base64), (byte) => byte.charCodeAt(0));
    if (!bytes.length || bytes.length % 2 !== 0) return;
    const pcm = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const audio = this.context.createBuffer(1, bytes.length / 2, PLAYBACK_RATE);
    const samples = audio.getChannelData(0);
    for (let index = 0; index < samples.length; index++)
      samples[index] = pcm.getInt16(index * 2, true) / 32768;

    const source = this.context.createBufferSource();
    source.buffer = audio;
    source.connect(this.output);
    source.onended = () => {
      source.disconnect();
      this.sources.delete(source);
      if (!this.playing) this.onDrain();
    };
    this.sources.add(source);
    const now = this.context.currentTime;
    const start =
      this.playbackEnd > now ? this.playbackEnd : now + JITTER_BUFFER_SECONDS;
    source.start(start);
    this.playbackEnd = start + audio.duration;
  }

  flush() {
    for (const source of this.sources) {
      source.onended = null;
      source.stop();
      source.disconnect();
    }
    this.sources.clear();
    this.playbackEnd = 0;
  }

  async close() {
    if (this.closed) return;
    this.closed = true;
    voiceLevels.detachOutput(this.output);
    voiceLevels.setUser(0);
    if (this.capture) {
      this.capture.port.close();
      this.capture.disconnect();
    }
    for (const track of this.stream?.getTracks() ?? []) track.stop();
    this.flush();
    await this.context.close();
  }
}
