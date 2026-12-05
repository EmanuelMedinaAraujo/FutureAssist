export type PlaytestFields = Record<
  string,
  string | number | boolean | null | undefined
>;

const secretVariables = [
  "GEMINI_API_KEY",
  "OPENAI_API_KEY",
  "ELEVENLABS_API_KEY",
  "TELEGRAM_BOT_TOKEN",
];

function printable(text: string) {
  let redacted = text;
  for (const name of secretVariables) {
    const secret = process.env[name]?.trim();
    if (secret) redacted = redacted.replaceAll(secret, "[redacted]");
  }
  const clean = redacted
    .replace(
      /\b(?:AIza[\w-]{35}|sk[-_][\w-]{16,}|ek_[\w-]{16,}|auth_tokens\/[\w-]+|\d{7,}:\w{30,})\b/g,
      "[redacted]",
    )
    .replace(/\s+/gu, " ")
    .trim();
  return JSON.stringify(clean.length > 180 ? `${clean.slice(0, 179)}…` : clean);
}

export function playtestLog(
  sessionId: string,
  event: string,
  fields: PlaytestFields = {},
) {
  const parts = [new Date().toISOString(), event, `session=${sessionId}`];
  for (const [key, value] of Object.entries(fields)) {
    if (value !== undefined)
      parts.push(
        `${key}=${typeof value === "string" ? printable(value) : value}`,
      );
  }
  console.info(parts.join(" "));
}
