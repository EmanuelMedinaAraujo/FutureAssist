# Voice fixture

`flash-lights.wav` says “Mara, please flash my lights.” Gemini `gemini-3.8-flash-tts` synthesized the line in Kore's voice, using the text of the line as the entire prompt. The source audio was resampled to mono 16 kHz PCM16, trailing near-silence was trimmed, and the WAV was padded with one second before and 18 seconds after the clip. Chromium loops the file. The test mutes the microphone after the spoken action to keep the loop out of the announcement turn.

`tea-alert.wav` says “I'd love a cup of tea.” It uses Gemini `gemini-3.8-flash-tts` in Kore's voice, resampled to mono 16 kHz PCM16. It has one second of silence before the line and 22 seconds after it. The escalation test mutes the loop after the first alert.
