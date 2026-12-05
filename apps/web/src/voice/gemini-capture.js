const INPUT_RATE = 16000;
const FRAME_SAMPLES = INPUT_RATE / 50;

class GeminiCapture extends AudioWorkletProcessor {
  inputPerSample = sampleRate / INPUT_RATE;
  remaining = this.inputPerSample;
  sum = 0;
  frame = new DataView(new ArrayBuffer(FRAME_SAMPLES * 2));
  offset = 0;
  energy = 0;

  process(inputs) {
    const channel = inputs[0]?.[0];
    if (!channel) return true;

    for (const sample of channel) {
      // Average source samples over each destination sample's time window.
      // Carry fractional windows across rendering blocks for e.g. 44.1 kHz.
      let available = 1;
      while (available > 0) {
        const used = Math.min(available, this.remaining);
        this.sum += sample * used;
        this.remaining -= used;
        available -= used;
        if (this.remaining > 1e-8) continue;

        const value = Math.max(-1, Math.min(1, this.sum / this.inputPerSample));
        this.frame.setInt16(
          this.offset * 2,
          Math.round(value * (value < 0 ? 32768 : 32767)),
          true,
        );
        this.offset++;
        this.energy += value * value;
        this.sum = 0;
        this.remaining = this.inputPerSample;
        if (this.offset === FRAME_SAMPLES) {
          const pcm = this.frame.buffer;
          const rms = Math.sqrt(this.energy / FRAME_SAMPLES);
          this.port.postMessage({ pcm, rms }, [pcm]);
          this.frame = new DataView(new ArrayBuffer(FRAME_SAMPLES * 2));
          this.offset = 0;
          this.energy = 0;
        }
      }
    }
    return true;
  }
}

registerProcessor("gemini-capture", GeminiCapture);
