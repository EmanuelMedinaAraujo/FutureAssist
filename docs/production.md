# Deployment

Use the [README](../README.md) to start with Docker Compose or build manually. Chrome needs localhost or HTTPS for microphone access. For remote use, keep the app port private behind an authenticated HTTPS reverse proxy with WebSocket upgrades.

## Voice configuration

- **ElevenLabs Max** uses `ELEVENLABS_API_KEY` with Agents read/write and Voices read. The server provisions Mara and the client tools on first use. Set `ELEVENLABS_REALTIME_MODEL=eleven_realtime_v1_mini` to use Mini.
- **Gemini Live** uses `GEMINI_API_KEY`. It also enables optional semantic fallback for final transcripts.
- **GPT Live** uses `OPENAI_API_KEY` with access to Live, Realtime transcription and speech, Responses, and Models read. Use `OPENAI_PROJECT_ID` and `OPENAI_ORGANIZATION_ID` to select a scope when needed.
- Put local settings in ignored `.env.local`, using [the environment template](../.env.example). Compose loads it after `.env`. Manual startup reads both. If a model says **Setup required**, add its key and restart the manual server or run `docker compose up -d --force-recreate`. For remote GPT Live, set `GPT_LIVE_ORIGIN` to the exact browser origin.
- Set `VOICE_PROVIDER` to select the initial model. The title still offers other configured models. The private reviewer ZIP contains credentials and is for the intended reviewer.

All voice providers share a semantic check for spoken replies to Mara’s phone offer. The server sends the finalized reply text to OpenAI Responses when configured and can use Gemini Flash-Lite if Responses is unavailable. **Y** and **N** also answer the offer directly.

## Operating the demo

The GPT Live server defaults to four concurrent calls and 12 starts per minute. Configure `GPT_LIVE_MAX_SESSIONS` and `GPT_LIVE_STARTS_PER_MINUTE` for the deployment. OpenAI usage includes the live session, transcription, Responses and farewell rendering. [OpenAI pricing](https://developers.openai.com/api/docs/pricing) · [Data controls](https://developers.openai.com/api/docs/guides/your-data)

Keep an app session on the same instance for WebSocket, voice HTTP and goodbye requests. The demo uses one local SQLite profile per deployment. For shared hosting, add authenticated user and data isolation, project spend limits and provider health alerts. Keep credentials and session media out of shared logs.
