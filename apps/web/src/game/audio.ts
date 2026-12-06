/** Small synthesised soundscape: no audio files, works offline. */
export class GameAudio {
  private hum?: GainNode;
  private engine?: { osc: OscillatorNode; gain: GainNode };
  private noise?: AudioBuffer;
  private stepAt = 0;

  constructor(private ctx: AudioContext | null) {}

  private ok() {
    return this.ctx?.state === "running" ? this.ctx : null;
  }

  private noiseBuffer(ctx: AudioContext) {
    if (this.noise) return this.noise;
    const buffer = ctx.createBuffer(1, ctx.sampleRate * 2, ctx.sampleRate);
    const data = buffer.getChannelData(0);
    let last = 0;
    for (let i = 0; i < data.length; i++) {
      // Brown noise: deep rumble for ventilation and tyres.
      last = (last + 0.02 * (Math.random() * 2 - 1)) / 1.02;
      data[i] = last * 3.5;
    }
    this.noise = buffer;
    return buffer;
  }

  /** Ventilation rumble plus a faint 100 Hz fluorescent buzz. */
  startAmbience() {
    const ctx = this.ok();
    if (!ctx || this.hum) return;
    const gain = ctx.createGain();
    gain.gain.value = 0.0001;
    gain.gain.exponentialRampToValueAtTime(0.16, ctx.currentTime + 2);
    gain.connect(ctx.destination);
    const src = ctx.createBufferSource();
    src.buffer = this.noiseBuffer(ctx);
    src.loop = true;
    const lp = ctx.createBiquadFilter();
    lp.type = "lowpass";
    lp.frequency.value = 380;
    src.connect(lp).connect(gain);
    src.start();
    const buzz = ctx.createOscillator();
    buzz.frequency.value = 100;
    buzz.type = "sawtooth";
    const buzzGain = ctx.createGain();
    buzzGain.gain.value = 0.004;
    buzz.connect(buzzGain).connect(gain);
    buzz.start();
    this.hum = gain;
  }

  /** Idle-to-low engine note while driving in. */
  engineOn() {
    const ctx = this.ok();
    if (!ctx || this.engine) return;
    const osc = ctx.createOscillator();
    osc.type = "sawtooth";
    osc.frequency.value = 38;
    const lp = ctx.createBiquadFilter();
    lp.type = "lowpass";
    lp.frequency.value = 160;
    const gain = ctx.createGain();
    gain.gain.value = 0.05;
    osc.connect(lp).connect(gain).connect(ctx.destination);
    osc.start();
    this.engine = { osc, gain };
  }

  engineSpeed(metresPerSecond: number) {
    const ctx = this.ok();
    if (!ctx || !this.engine) return;
    this.engine.osc.frequency.setTargetAtTime(
      32 + metresPerSecond * 6,
      ctx.currentTime,
      0.2,
    );
  }

  engineOff() {
    const ctx = this.ok();
    if (!ctx || !this.engine) return;
    const { osc, gain } = this.engine;
    gain.gain.setTargetAtTime(0.0001, ctx.currentTime, 0.25);
    osc.stop(ctx.currentTime + 1.5);
    this.engine = undefined;
  }

  private burst(duration: number, freq: number, volume: number, q = 1) {
    const ctx = this.ok();
    if (!ctx) return;
    const src = ctx.createBufferSource();
    src.buffer = this.noiseBuffer(ctx);
    const bp = ctx.createBiquadFilter();
    bp.type = "bandpass";
    bp.frequency.value = freq;
    bp.Q.value = q;
    const gain = ctx.createGain();
    const now = ctx.currentTime;
    gain.gain.setValueAtTime(volume, now);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + duration);
    src.connect(bp).connect(gain).connect(ctx.destination);
    src.start(now, Math.random());
    src.stop(now + duration + 0.05);
  }

  door(quiet = false) {
    // The full-volume door can bleed into the live microphone on speakers.
    const gain = quiet ? 0.08 : 1;
    this.burst(0.25, 220, 1.6 * gain, 0.8);
    window.setTimeout(() => this.burst(0.18, 140, 2.2 * gain, 1.2), 1300);
  }

  /** Called every frame while walking; emits a scuff per step. */
  footsteps(moving: boolean, running: boolean, now: number) {
    if (!moving) return;
    const interval = running ? 0.32 : 0.52;
    if (now - this.stepAt < interval) return;
    this.stepAt = now;
    this.burst(0.09, 900 + Math.random() * 300, running ? 0.9 : 0.6, 2.5);
  }

  horn() {
    const ctx = this.ok();
    if (!ctx) return;
    const now = ctx.currentTime;
    const gain = ctx.createGain();
    gain.gain.setValueAtTime(0.001, now);
    gain.gain.exponentialRampToValueAtTime(0.08, now + 0.03);
    gain.gain.setValueAtTime(0.08, now + 0.5);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.65);
    gain.connect(ctx.destination);
    for (const frequency of [349, 440]) {
      const osc = ctx.createOscillator();
      osc.type = "square";
      osc.frequency.value = frequency;
      const lp = ctx.createBiquadFilter();
      lp.frequency.value = 1800;
      osc.connect(lp).connect(gain);
      osc.start(now);
      osc.stop(now + 0.66);
    }
  }

  chime() {
    const ctx = this.ok();
    if (!ctx) return;
    const now = ctx.currentTime;
    [660, 880].forEach((f, i) => {
      const osc = ctx.createOscillator();
      osc.type = "sine";
      osc.frequency.value = f;
      const gain = ctx.createGain();
      gain.gain.setValueAtTime(0.0001, now + i * 0.28);
      gain.gain.exponentialRampToValueAtTime(0.07, now + i * 0.28 + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + i * 0.28 + 0.9);
      osc.connect(gain).connect(ctx.destination);
      osc.start(now + i * 0.28);
      osc.stop(now + i * 0.28 + 1);
    });
  }

  /**
   * A phone ringing until the returned function stops it: Lena's phone a
   * bright double trill, a friend's phone across town softer and lower.
   */
  ring(kind: "own" | "friend" = "own") {
    const tones = kind === "own" ? [1320, 1760] : [880, 1100];
    const level = kind === "own" ? 0.035 : 0.02;
    const burst = () => {
      const ctx = this.ok();
      if (!ctx) return;
      const now = ctx.currentTime;
      for (let i = 0; i < 2; i++) {
        const start = now + i * 0.42;
        const gain = ctx.createGain();
        gain.gain.setValueAtTime(0.0001, start);
        gain.gain.exponentialRampToValueAtTime(level, start + 0.02);
        gain.gain.setValueAtTime(level, start + 0.3);
        gain.gain.exponentialRampToValueAtTime(0.0001, start + 0.36);
        gain.connect(ctx.destination);
        tones.forEach((frequency, j) => {
          const osc = ctx.createOscillator();
          osc.type = "sine";
          osc.frequency.value = frequency;
          // A fast warble between the two tones, like a phone trill.
          const trill = ctx.createGain();
          trill.gain.value = 0;
          for (let t = 0; t < 0.36; t += 0.05)
            trill.gain.setValueAtTime(
              (Math.round(t / 0.05) + j) % 2,
              start + t,
            );
          osc.connect(trill).connect(gain);
          osc.start(start);
          osc.stop(start + 0.37);
        });
      }
    };
    burst();
    const timer = window.setInterval(burst, 2600);
    return () => window.clearInterval(timer);
  }

  stopAll() {
    this.hum?.gain.setTargetAtTime(0.0001, this.ctx?.currentTime ?? 0, 0.3);
    this.hum = undefined;
    this.engineOff();
  }
}
