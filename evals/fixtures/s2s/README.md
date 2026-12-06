# Speech fixtures

The reference transcripts and variant mappings are in [s2s-cases.mjs](../../s2s-cases.mjs). All files are mono, 16 kHz, signed 16-bit PCM WAV.

- `accept`, `decline`, `arrival`, `cookies` and `tea` reuse the [browser fixtures](../../../e2e/fixtures/README.md), with leading and trailing near-silence trimmed.
- `approach`, `hang-up`, `honk`, `joke`, `lights-off`, `lights-on`, `lock` and `nope` were generated once with ElevenLabs Flash v2.5 using the voice `21m00Tcm4TlvDq8ikWAM`. The reference transcript was the entire synthesis input. The clips were trimmed and converted to PCM16 with FFmpeg.
- The runner adds seeded, low-frequency garage-like noise to `arrival` at 10 dB clip RMS SNR. It reuses `joke` at 1.25× speed and −12 dB for the fast, quiet case. For barge-in, it plays `hang-up` as Mara begins answering `joke`.

The benchmark streams these fixtures directly. It needs no TTS account on reruns.
