/**
 * Live loudness of the call for the HUD: Mara's output (read from an analyser
 * on playback) and the microphone (RMS from the capture worklet).
 */
const state: { analyser?: AnalyserNode; user: number; buffer?: Float32Array } =
  { user: 0 };

export const voiceLevels = {
  attachOutput(analyser: AnalyserNode) {
    state.analyser = analyser;
    state.buffer = new Float32Array(analyser.fftSize);
  },
  detachOutput(analyser: AnalyserNode) {
    if (state.analyser === analyser) state.analyser = state.buffer = undefined;
  },
  setUser(rms: number) {
    state.user = rms;
  },
  /** Mara's loudness, 0–1. */
  agent() {
    const { analyser, buffer } = state;
    if (!analyser || !buffer) return 0;
    analyser.getFloatTimeDomainData(buffer as Float32Array<ArrayBuffer>);
    let sum = 0;
    for (const v of buffer) sum += v * v;
    return Math.min(1, Math.sqrt(sum / buffer.length) * 4);
  },
  /** Microphone loudness, 0–1. */
  user() {
    return Math.min(1, state.user * 6);
  },
};
