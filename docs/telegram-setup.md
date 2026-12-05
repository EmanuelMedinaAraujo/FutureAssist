# Link trusted contacts in Telegram

Night Companion always runs the simulated friends’ phones. When `TELEGRAM_BOT_TOKEN` is set, linked contacts also receive Telegram alerts.

1. Open a private chat with Telegram’s [@BotFather](https://t.me/BotFather). Send `/newbot`, choose a display name, and choose a unique username ending in `bot`.
2. Put the issued token in `TELEGRAM_BOT_TOKEN` in your server’s local `.env` and restart the app. Keep the token out of Git and out of shared messages.
3. In the Night Companion dashboard, open **Settings → Trusted contacts**. Edit the contact and select **Generate link code**.
4. Send that contact the bot’s public username and their one-time `/start <code>` command. The contact must open the bot in a private chat and send the command within ten minutes.
5. Select **Refresh link status** in settings and check that the contact shows **Telegram linked**. Unlink from the same contact editor if the contact changes accounts.

The app uses Bot API long polling, so the container only needs outbound access. Run one polling instance per token and use a bot without an existing webhook. Contacts receive a text alert with **I’m on it**, a live map pin, and a Gemini-generated spoken briefing if TTS is available. The map pin uses simulated garage coordinates near TUM Garching. Acknowledging an alert closes its acknowledgement button and ends that attempt’s location sharing.

The container includes `opusenc` for OGG/Opus voice messages. A local run without the encoder attaches a WAV briefing. If Gemini TTS is unavailable or takes longer than the attempt, Telegram still sends the text alert and map pin.

[Telegram bot setup](https://core.telegram.org/bots/features#creating-a-new-bot) · [Telegram Bot API](https://core.telegram.org/bots/api)
