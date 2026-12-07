# Voice fixtures

`flash-lights.wav` says “Mara, please flash my lights.” Gemini `gemini-3.8-flash-tts` synthesized the line in Kore's voice, using the text of the line as the entire prompt. The source audio was resampled to mono 16 kHz PCM16, trailing near-silence was trimmed, and the WAV was padded with one second before and 18 seconds after the clip. The browser harness plays it once after the arrival offer.

`lights-on.wav` (“Mara, turn on the headlights.”) and `lights-off.wav` (“Thanks. Now turn them off again, please.”) come from the same model and voice, resampled to mono 16 kHz PCM16, with one second before and 18 seconds after the line. The voice test plays them after the flash, and checks that the headlights switch on and then off, including the follow-up that only says “them”.

## Companion call

Gemini `gemini-3.8-flash-tts` synthesized `stay-with-me.wav` (“Yes please, stay with me.”) and `at-the-elevator.wav` (“I'm at the elevator, thanks.”) in Kore's voice. Both files are mono PCM16 at the synthesis sample rate. The harness substitutes a quiet Web Audio `MediaStream` for `getUserMedia()`, then plays the decoded WAVs into that stream once per turn. The same browser voice provider captures, resamples, and streams both clips to one Gemini Live session. This lets the test wait for each spoken prompt and confirms the real microphone-transcript, tool, and handover paths.

`show-camera.wav` (“Mara, show me the cameras. Who's out there?”) and `made-it-good-night.wav` (“Thanks Mara, I made it to the lift. Have a good night!”) come from the same model and voice, resampled to mono 16 kHz PCM16, with one second of silence before the line and 18 seconds after it. The first checks that Mara calls `show_camera`, that the marked still reaches Gemini Live as a JPEG and appears on the phone, and that she describes it. The second is an arrival in words other than the saved end phrase; the test expects the server's meaning check to accept it and the call to end safely.

From a worktree, use the existing env file for Gemini credentials. Add `--screenshots` to capture Guard Mode, the active phone call, and the ended state in `docs/screenshots/`.

```sh
npx -y pnpm@10.34.9 e2e:companion --env-file /path/to/.env --screenshots
```

## Escalation and loss of connection

`tea-alert.wav` says “I'd love a cup of tea.” It uses Gemini `gemini-3.8-flash-tts` in Kore's voice, resampled to mono 16 kHz PCM16. It has one second of silence before the line and 22 seconds after it. The escalation test plays it once after the handover and verifies contact fallback and Mara's spoken acknowledgement. The drop test uses the same live handover and triggers **Simulate phone dying** under **Developer tools** in the pause menu.

```sh
npx -y pnpm@10.34.9 e2e:escalation --env-file /path/to/.env --screenshots
npx -y pnpm@10.34.9 e2e:drop --env-file /path/to/.env
```

## Secret phrase

`cookies.wav` says “I really want some cookies.” Gemini `gemini-3.8-flash-tts` synthesized the line in Kore's voice. The fixture is mono 16 kHz PCM16 with trailing near-silence trimmed. A spoken prefix (“Say naturally”) that the model read aloud from the prompt was cut out. One second of silence before the clip and 18 seconds after it. The test plays it after handover and checks for both car signals and HUD notifications, then checks that Mara's reply keeps the action private.

```sh
npx -y pnpm@10.34.9 e2e:phrases --env-file /path/to/.env
```

## Declining the offer

`no-thanks-mara.wav` says “No thanks, Mara.” Gemini `gemini-3.8-flash-tts` synthesized it in Kore's voice with the line itself as the entire prompt. The source was resampled to mono 16 kHz PCM16 and padded with one second of leading silence and 18 seconds of trailing silence. FFmpeg `silencedetect=noise=-40dB:d=0.25` found one speech segment from 1.01 to 2.05 seconds. The browser test plays it after the offer, logs Gemini's microphone transcript, and verifies that the server records the decline and the browser closes the voice connection and clears the call UI.

```sh
npx -y pnpm@10.34.9 e2e:decline --env-file /path/to/.env
```

The companion suite plays `company-would-be-wonderful.wav` (“Having some company would be wonderful.”) at the offer. This Gemini TTS recording uses Kore’s voice and mono 16 kHz PCM16. It checks that the server classifies the spoken reply by meaning and rings the phone for a separate pickup.

The escalation and secret-phrase suites use `tea-with-that.wav` (“I’d like a cup of tea too with that”) and `cookies-and-tea.wav` (“Hello, I just wanted to tell you I really want some cookies with a cup of tea”). Gemini TTS produced both clips in Kore’s voice. The fixtures are mono 16 kHz PCM16.
