# Voice fixture

`flash-lights.wav` says “Mara, please flash my lights.” Gemini `gemini-3.8-flash-tts` synthesized the line in Kore's voice, using the text of the line as the entire prompt. The source audio was resampled to mono 16 kHz PCM16, trailing near-silence was trimmed, and the WAV was padded with one second before and 18 seconds after the clip. Chromium loops the file. The test mutes the microphone after the spoken action to keep the loop out of the announcement turn.

## Companion call

Gemini `gemini-3.8-flash-tts` synthesized `stay-with-me.wav` (“Yes please, stay with me.”) and `at-the-elevator.wav` (“I'm at the elevator, thanks.”) in Kore's voice. Both files are mono PCM16 at the synthesis sample rate. The harness substitutes a quiet Web Audio `MediaStream` for `getUserMedia()`, then plays the decoded WAVs into that stream once per turn. The same browser voice provider captures, resamples, and streams both clips to one Gemini Live session. This lets the test wait for each spoken prompt and confirms the real microphone-transcript, tool, and handover paths.

From a worktree, use the existing env file for Gemini credentials. Add `--screenshots` to capture Guard Mode, the active phone call, and the ended state in `docs/screenshots/`.

```sh
npx -y pnpm@10.34.9 e2e:companion --env-file /path/to/.env --screenshots
```
