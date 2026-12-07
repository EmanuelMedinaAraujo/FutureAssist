import { randomBytes, randomUUID } from "node:crypto";
import { mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type {
  CompanionProfile,
  ContactSettings,
  DynamicVariables,
  EscalationIncident,
  MemoryEntry,
  PhraseSettings,
  SavedContact,
  SessionEntry,
  TranscriptRule,
} from "@night-companion/shared";
import demo from "../demo-profile.json" with { type: "json" };
import { transcriptRules } from "../transcript-matcher.js";

const LINK_TTL_MS = 10 * 60_000;
const vehicleRules = transcriptRules.filter(({ kind }) => kind === "vehicle");
const phraseKinds = {
  deterrent: "deterrent",
  alertFriends: "alert_friends",
  end: "end",
} as const;

type ContactRow = Omit<SavedContact, "enabled" | "telegramLinked"> & {
  enabled: number;
  telegramChatId: string | null;
};

type SessionRow = Omit<SessionEntry, "escalation" | "summary"> & {
  escalation: string | null;
  summary: string | null;
};

export function createMemoryStore(path = resolve("data/night-companion.db")) {
  if (path !== ":memory:") mkdirSync(dirname(path), { recursive: true });
  const db = new DatabaseSync(path);
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA busy_timeout = 5000;
    CREATE TABLE IF NOT EXISTS profile (
      id INTEGER PRIMARY KEY CHECK (id = 1),
      name TEXT NOT NULL,
      opt_in INTEGER NOT NULL
    ) STRICT;
    CREATE TABLE IF NOT EXISTS contacts (
      id TEXT PRIMARY KEY,
      first_name TEXT NOT NULL,
      relation TEXT NOT NULL,
      priority INTEGER NOT NULL,
      telegram_chat_id TEXT,
      enabled INTEGER NOT NULL,
      link_code TEXT UNIQUE,
      link_expires_at INTEGER
    ) STRICT;
    CREATE TABLE IF NOT EXISTS phrases (
      kind TEXT PRIMARY KEY,
      phrase TEXT NOT NULL,
      rule TEXT
    ) STRICT;
    CREATE TABLE IF NOT EXISTS memories (
      id INTEGER PRIMARY KEY,
      text TEXT NOT NULL UNIQUE,
      source TEXT NOT NULL,
      created_at INTEGER NOT NULL
    ) STRICT;
    CREATE TABLE IF NOT EXISTS sessions (
      id TEXT PRIMARY KEY,
      started_at INTEGER NOT NULL,
      ended_at INTEGER,
      outcome TEXT NOT NULL DEFAULT 'active',
      escalation TEXT,
      summary TEXT
    ) STRICT;
  `);

  function transaction<T>(fn: () => T): T {
    db.exec("BEGIN IMMEDIATE");
    try {
      const result = fn();
      db.exec("COMMIT");
      return result;
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
  }

  const insertContact = db.prepare(`
    INSERT INTO contacts (id, first_name, relation, priority, enabled)
    VALUES (?, ?, ?, (SELECT COALESCE(MAX(priority), 0) + 1 FROM contacts), ?)
  `);
  const insertMemory = db.prepare(
    "INSERT OR IGNORE INTO memories (text, source, created_at) VALUES (?, ?, ?)",
  );
  transaction(() => {
    const { changes } = db
      .prepare("INSERT OR IGNORE INTO profile VALUES (1, ?, 1)")
      .run(demo.user_name);
    if (!changes) return;
    insertContact.run(randomUUID(), "Anna", "Sister", 1);
    insertContact.run(randomUUID(), "Mom", "Mother", 1);
    for (const text of demo.memories.split("\n- ")) {
      insertMemory.run(text.replace(/^- /, ""), "demo", Date.now());
    }
    const addPhrase = db.prepare("INSERT INTO phrases VALUES (?, ?, ?)");
    for (const rule of transcriptRules) {
      if (rule.kind !== "vehicle")
        addPhrase.run(rule.kind, rule.phrases[0] ?? "", JSON.stringify(rule));
    }
    addPhrase.run("end", demo.end_phrase_hint, null);
  });
  // Older demo databases carry a morning memory that sounded odd at midnight.
  db.prepare(
    "UPDATE memories SET text = ? WHERE source = 'demo' AND text = ?",
  ).run(
    "She is halfway through a mystery novel and reads a chapter before bed.",
    "She likes doing the Sunday crossword over breakfast.",
  );

  const profileQuery = db.prepare(
    "SELECT name, opt_in FROM profile WHERE id = 1",
  );
  const contactsQuery = db.prepare(`
    SELECT id, first_name AS firstName, relation, priority, enabled, telegram_chat_id AS telegramChatId
    FROM contacts ORDER BY priority, id
  `);
  const phraseQuery = db.prepare("SELECT kind, phrase, rule FROM phrases");
  const memoriesQuery = db.prepare(`
    SELECT id, text, source, created_at AS createdAt
    FROM memories ORDER BY created_at DESC, id LIMIT 100
  `);

  function getProfile(): CompanionProfile {
    const row = profileQuery.get() as { name: string; opt_in: number };
    return { name: row.name, optIn: Boolean(row.opt_in) };
  }

  function getContacts() {
    return (contactsQuery.all() as ContactRow[]).map((row) => ({
      ...row,
      enabled: Boolean(row.enabled),
    }));
  }

  function getPublicContacts(): SavedContact[] {
    return getContacts().map(({ telegramChatId, ...contact }) => ({
      ...contact,
      telegramLinked: telegramChatId !== null,
    }));
  }

  function getPhrases(): PhraseSettings {
    const phrases = Object.fromEntries(
      phraseQuery
        .all()
        .map(({ kind, phrase }) => [String(kind), String(phrase)]),
    );
    return {
      deterrent: phrases.deterrent ?? "",
      alertFriends: phrases.alert_friends ?? "",
      end: phrases.end ?? "",
    };
  }

  function getMemories() {
    return memoriesQuery.all() as unknown as MemoryEntry[];
  }

  let revision = 0;
  return {
    close: () => db.close(),
    getProfile,
    updateProfile(profile: CompanionProfile) {
      db.prepare("UPDATE profile SET name = ?, opt_in = ? WHERE id = 1").run(
        profile.name,
        Number(profile.optIn),
      );
    },
    getContacts,
    getPublicContacts,
    addContact(contact: ContactSettings) {
      const id = randomUUID();
      insertContact.run(
        id,
        contact.firstName,
        contact.relation,
        Number(contact.enabled),
      );
      return id;
    },
    updateContact(id: string, contact: ContactSettings) {
      return Boolean(
        db
          .prepare(`
        UPDATE contacts SET first_name = ?, relation = ?, enabled = ? WHERE id = ?
      `)
          .run(contact.firstName, contact.relation, Number(contact.enabled), id)
          .changes,
      );
    },
    deleteContact: (id: string) =>
      Boolean(db.prepare("DELETE FROM contacts WHERE id = ?").run(id).changes),
    reorderContacts(ids: string[]) {
      return transaction(() => {
        const current = new Set(getContacts().map(({ id }) => id));
        if (
          current.size !== ids.length ||
          new Set(ids).size !== ids.length ||
          !ids.every((id) => current.has(id))
        ) {
          return false;
        }
        const update = db.prepare(
          "UPDATE contacts SET priority = ? WHERE id = ?",
        );
        ids.forEach((id, index) => {
          update.run(index + 1, id);
        });
        return true;
      });
    },
    makeLinkCode(id: string, now = Date.now()) {
      const code = randomBytes(9).toString("base64url");
      const expiresAt = now + LINK_TTL_MS;
      const result = db
        .prepare(
          "UPDATE contacts SET link_code = ?, link_expires_at = ? WHERE id = ?",
        )
        .run(code, expiresAt, id);
      return result.changes ? { code, expiresAt } : undefined;
    },
    linkTelegram(code: string, chatId: string, now = Date.now()) {
      return Boolean(
        db
          .prepare(`
        UPDATE contacts SET telegram_chat_id = ?, link_code = NULL, link_expires_at = NULL
        WHERE link_code = ? AND link_expires_at > ?
          AND NOT EXISTS (SELECT 1 FROM contacts AS other WHERE other.telegram_chat_id = ? AND other.id <> contacts.id)
      `)
          .run(chatId, code, now, chatId).changes,
      );
    },
    unlinkTelegram(id: string) {
      return Boolean(
        db
          .prepare(`
        UPDATE contacts SET telegram_chat_id = NULL, link_code = NULL, link_expires_at = NULL WHERE id = ?
      `)
          .run(id).changes,
      );
    },
    getPhrases,
    updatePhrases(phrases: PhraseSettings) {
      transaction(() => {
        const update = db.prepare(
          "UPDATE phrases SET phrase = ? WHERE kind = ?",
        );
        for (const key of Object.keys(
          phraseKinds,
        ) as (keyof PhraseSettings)[]) {
          update.run(phrases[key], phraseKinds[key]);
        }
      });
      revision++;
    },
    getRuleRevision: () => revision,
    getRules(): TranscriptRule[] {
      const saved = phraseQuery.all().flatMap(({ phrase, rule }) => {
        if (typeof rule !== "string" || typeof phrase !== "string") return [];
        const original = JSON.parse(rule) as TranscriptRule;
        if (original.kind === "vehicle") return [];
        if (phrase === original.phrases[0]) return [original];
        const { keywords: _seedKeywords, ...rest } = original;
        return [{ ...rest, phrases: [phrase] }];
      });
      // Older profiles have incomplete or stale copies of the built-in actions.
      return [...saved, ...vehicleRules];
    },
    dynamicVariables(): DynamicVariables {
      const profile = getProfile();
      return {
        ...demo,
        user_name: profile.name,
        car_name: `${profile.name}’s car`,
        end_phrase_hint: getPhrases().end,
        contacts: getContacts()
          .filter(({ enabled }) => enabled)
          .map(({ firstName }) => firstName)
          .join(", "),
        memories: profile.optIn
          ? getMemories()
              .slice(0, 8)
              .map(({ text }) => `- ${text}`)
              .join("\n")
          : "",
      };
    },
    getMemories,
    deleteMemory(id: number) {
      return transaction(() => {
        const memory = db
          .prepare("DELETE FROM memories WHERE id = ? RETURNING text")
          .get(id);
        if (typeof memory?.text !== "string") return false;
        db.prepare(`
          UPDATE sessions SET summary = (
            SELECT json_group_array(value) FROM json_each(sessions.summary) WHERE value <> ?
          )
          WHERE EXISTS (SELECT 1 FROM json_each(sessions.summary) WHERE value = ?)
        `).run(memory.text, memory.text);
        return true;
      });
    },
    startSession(id: string, now = Date.now()) {
      db.prepare(
        "INSERT OR IGNORE INTO sessions (id, started_at) VALUES (?, ?)",
      ).run(id, now);
    },
    finishSession(
      id: string,
      outcome: Exclude<SessionEntry["outcome"], "active">,
      now = Date.now(),
    ) {
      db.prepare(
        "UPDATE sessions SET outcome = ?, ended_at = ? WHERE id = ?",
      ).run(outcome, now, id);
    },
    recordIncident(incident: EscalationIncident) {
      db.prepare("UPDATE sessions SET escalation = ? WHERE id = ?").run(
        JSON.stringify(incident),
        incident.sessionId,
      );
    },
    saveSummary(id: string, bullets: string[], now = Date.now()) {
      transaction(() => {
        const result = db
          .prepare(
            "UPDATE sessions SET summary = ? WHERE id = ? AND summary IS NULL",
          )
          .run(JSON.stringify(bullets), id);
        if (result.changes)
          for (const text of bullets) insertMemory.run(text, "session", now);
      });
    },
    getSessions(): SessionEntry[] {
      const rows = db
        .prepare(`
        SELECT id, started_at AS startedAt, ended_at AS endedAt, outcome, escalation, summary
        FROM sessions ORDER BY started_at DESC LIMIT 20
      `)
        .all() as SessionRow[];
      return rows.map(({ escalation, summary, ...row }) => ({
        ...row,
        escalation: escalation ? JSON.parse(escalation) : null,
        summary: summary ? JSON.parse(summary) : [],
      }));
    },
  };
}

export type MemoryStore = ReturnType<typeof createMemoryStore>;
