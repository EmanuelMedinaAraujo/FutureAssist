import type {
  CompanionSettings,
  ContactSettings,
  SessionEntry,
} from "@night-companion/shared";
import { type FormEvent, useEffect, useRef, useState } from "react";

type LinkCode = { code: string; expiresAt: number };
type Mutation = (
  path: string,
  method: string,
  data?: object,
) => Promise<boolean>;

const emptyContact: ContactSettings = {
  firstName: "",
  relation: "",
  enabled: true,
};
const outcomes: Record<SessionEntry["outcome"], string> = {
  active: "In progress",
  safe_arrival: "Safe arrival",
  user_request: "Ended on request",
  contact_acknowledged: "Contact acknowledged",
  unanswered: "Alert unanswered",
};
const dateTime = new Intl.DateTimeFormat(undefined, {
  dateStyle: "medium",
  timeStyle: "short",
});
const time = new Intl.DateTimeFormat(undefined, { timeStyle: "medium" });

async function settingsRequest<T>(
  path = "",
  method = "GET",
  data?: object,
  signal?: AbortSignal,
): Promise<T> {
  const response = await fetch(`/api/settings${path}`, {
    method,
    body: data ? JSON.stringify(data) : undefined,
    headers: data ? { "Content-Type": "application/json" } : undefined,
    signal,
  });
  const result = await response.json();
  if (!response.ok) throw new Error(result.error ?? "Could not load settings.");
  return result;
}

function formValues(event: FormEvent<HTMLFormElement>) {
  event.preventDefault();
  return new FormData(event.currentTarget);
}

function ContactForm({
  contact = emptyContact,
  onSave,
  onCancel,
  busy,
}: {
  contact?: ContactSettings;
  onSave: (contact: ContactSettings) => Promise<boolean>;
  onCancel: () => void;
  busy: boolean;
}) {
  return (
    <form
      className="settings-contact-form"
      onSubmit={(event) => {
        const values = formValues(event);
        void onSave({
          firstName: String(values.get("firstName")),
          relation: String(values.get("relation")),
          enabled: values.has("enabled"),
        }).then((saved) => {
          if (saved) onCancel();
        });
      }}
    >
      <label>
        First name
        <input
          name="firstName"
          defaultValue={contact.firstName}
          maxLength={40}
          required
        />
      </label>
      <label>
        Relationship
        <input
          name="relation"
          defaultValue={contact.relation}
          maxLength={60}
          required
        />
      </label>
      <label className="settings-check">
        <input
          name="enabled"
          type="checkbox"
          defaultChecked={contact.enabled}
        />
        Receive alerts
      </label>
      <div className="settings-actions">
        <button type="submit" className="button primary-button" disabled={busy}>
          Save contact
        </button>
        <button
          type="button"
          className="button secondary-button"
          onClick={onCancel}
        >
          Cancel
        </button>
      </div>
    </form>
  );
}

function Contacts({
  settings,
  busy,
  mutate,
  createLink,
  refresh,
}: {
  settings: CompanionSettings;
  busy: boolean;
  mutate: Mutation;
  createLink: (id: string) => Promise<LinkCode | undefined>;
  refresh: () => void;
}) {
  const [editing, setEditing] = useState<string>();
  const [links, setLinks] = useState<Record<string, LinkCode | undefined>>({});
  const { contacts, telegramEnabled } = settings;
  function move(index: number, step: number) {
    const ids = contacts.map(({ id }) => id);
    const from = ids[index];
    const to = ids[index + step];
    if (!from || !to) return;
    ids[index] = to;
    ids[index + step] = from;
    void mutate("/contacts/order", "PUT", { ids });
  }

  return (
    <section className="settings-card" aria-labelledby="settings-contacts">
      <div className="settings-card-header">
        <div>
          <h3 id="settings-contacts">Trusted contacts</h3>
          <p>Alerts go down this list in priority order.</p>
        </div>
        <button
          type="button"
          className="button secondary-button"
          onClick={() => setEditing("new")}
          disabled={busy}
        >
          Add contact
        </button>
      </div>
      {contacts.length === 0 && (
        <p className="safety-muted">No trusted contacts saved.</p>
      )}
      <ol className="settings-contact-list">
        {contacts.map((contact, index) => {
          const link = links[contact.id];
          return (
            <li key={contact.id}>
              <div className="settings-contact">
                <span className="contact-priority" aria-hidden="true">
                  {index + 1}
                </span>
                <div>
                  <h4>{contact.firstName}</h4>
                  <p>
                    {contact.relation} ·{" "}
                    {contact.enabled ? "Alerts on" : "Alerts off"}
                  </p>
                  <p
                    className="contact-telegram"
                    data-linked={contact.telegramLinked}
                  >
                    {contact.telegramLinked
                      ? "Telegram linked"
                      : "Telegram unlinked"}
                  </p>
                </div>
                <div className="settings-actions">
                  <button
                    type="button"
                    className="button secondary-button safety-icon-button"
                    aria-label={`Move ${contact.firstName} up`}
                    disabled={busy || index === 0}
                    onClick={() => move(index, -1)}
                  >
                    ↑
                  </button>
                  <button
                    type="button"
                    className="button secondary-button safety-icon-button"
                    aria-label={`Move ${contact.firstName} down`}
                    disabled={busy || index === contacts.length - 1}
                    onClick={() => move(index, 1)}
                  >
                    ↓
                  </button>
                  <button
                    type="button"
                    className="button secondary-button"
                    onClick={() => setEditing(contact.id)}
                  >
                    Edit<span className="sr-only"> {contact.firstName}</span>
                  </button>
                </div>
              </div>
              {editing === contact.id && (
                <div className="settings-contact-details">
                  <ContactForm
                    contact={contact}
                    busy={busy}
                    onSave={(values) =>
                      mutate(`/contacts/${contact.id}`, "PUT", values)
                    }
                    onCancel={() => setEditing(undefined)}
                  />
                  <div className="settings-actions">
                    {telegramEnabled && (
                      <button
                        type="button"
                        className="button secondary-button"
                        disabled={busy}
                        onClick={() =>
                          void createLink(contact.id).then((value) => {
                            if (value)
                              setLinks((current) => ({
                                ...current,
                                [contact.id]: value,
                              }));
                          })
                        }
                      >
                        Generate link code
                      </button>
                    )}
                    {telegramEnabled && contact.telegramLinked && (
                      <button
                        type="button"
                        className="button secondary-button"
                        disabled={busy}
                        onClick={() =>
                          void mutate(
                            `/contacts/${contact.id}/link`,
                            "DELETE",
                          ).then((saved) => {
                            if (saved)
                              setLinks((current) => ({
                                ...current,
                                [contact.id]: undefined,
                              }));
                          })
                        }
                      >
                        Unlink Telegram
                      </button>
                    )}
                    <button
                      type="button"
                      className="button secondary-button settings-delete"
                      disabled={busy}
                      onClick={() =>
                        void mutate(`/contacts/${contact.id}`, "DELETE")
                      }
                    >
                      Remove contact
                    </button>
                  </div>
                  {link && (
                    <div className="settings-link-code">
                      <p>
                        Send this to the bot in Telegram before{" "}
                        {time.format(link.expiresAt)}.
                      </p>
                      <code>/start {link.code}</code>
                      <button
                        type="button"
                        className="button secondary-button"
                        disabled={busy}
                        onClick={refresh}
                      >
                        Refresh link status
                      </button>
                    </div>
                  )}
                </div>
              )}
            </li>
          );
        })}
      </ol>
      {editing === "new" && (
        <ContactForm
          busy={busy}
          onSave={(values) => mutate("/contacts", "POST", values)}
          onCancel={() => setEditing(undefined)}
        />
      )}
      {!telegramEnabled && (
        <p className="safety-muted">Telegram is disabled on this server.</p>
      )}
    </section>
  );
}

export function Settings({ close }: { close: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const lifecycle = useRef<AbortSignal>(null);
  const [settings, setSettings] = useState<CompanionSettings>();
  const [error, setError] = useState("");
  const [status, setStatus] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    const controller = new AbortController();
    lifecycle.current = controller.signal;
    dialog.current?.showModal();
    void settingsRequest<CompanionSettings>(
      "",
      "GET",
      undefined,
      controller.signal,
    )
      .then(setSettings)
      .catch((failure) => {
        if (!controller.signal.aborted) setError(failure.message);
      });
    return () => controller.abort();
  }, []);

  function refresh() {
    return settingsRequest<CompanionSettings>(
      "",
      "GET",
      undefined,
      lifecycle.current ?? undefined,
    ).then(setSettings);
  }

  async function save<T>(
    operation: () => Promise<T>,
    message: string,
    reload = true,
  ) {
    setBusy(true);
    setError("");
    setStatus("");
    try {
      const result = await operation();
      if (reload) await refresh();
      setStatus(message);
      return result;
    } catch (failure) {
      setError(
        failure instanceof Error ? failure.message : "Could not save settings.",
      );
    } finally {
      setBusy(false);
    }
  }

  const mutate: Mutation = async (path, method, data) =>
    Boolean(
      await save(
        () =>
          settingsRequest<object>(
            path,
            method,
            data,
            lifecycle.current ?? undefined,
          ),
        "Saved",
      ),
    );
  return (
    <dialog
      className="settings-dialog"
      ref={dialog}
      aria-labelledby="settings-title"
      onCancel={(event) => {
        event.preventDefault();
        close();
      }}
    >
      <header className="settings-header">
        <h2 id="settings-title">Settings</h2>
        <button
          type="button"
          className="button secondary-button safety-icon-button"
          aria-label="Close settings"
          onClick={close}
        >
          ×
        </button>
      </header>
      <div className="settings-body">
        {error && (
          <p className="settings-error" role="alert">
            {error}
          </p>
        )}
        {status && (
          <p className="settings-success" role="status">
            {status}
          </p>
        )}
        {!settings && !error && <p role="status">Loading settings…</p>}
        {settings && (
          <div className="settings-grid">
            <div className="settings-column">
              <section
                className="settings-card"
                aria-labelledby="settings-profile"
              >
                <div className="settings-card-header">
                  <h3 id="settings-profile">Profile</h3>
                </div>
                <form
                  key={JSON.stringify(settings.profile)}
                  className="settings-form"
                  onSubmit={(event) => {
                    const values = formValues(event);
                    void mutate("/profile", "PUT", {
                      name: values.get("name"),
                      optIn: values.has("optIn"),
                    });
                  }}
                >
                  <label>
                    Name
                    <input
                      name="name"
                      defaultValue={settings.profile.name}
                      required
                      maxLength={60}
                    />
                  </label>
                  <label className="settings-check">
                    <input
                      name="optIn"
                      type="checkbox"
                      defaultChecked={settings.profile.optIn}
                    />
                    Remember light conversation topics from my walks
                  </label>
                  <button
                    type="submit"
                    className="button primary-button"
                    disabled={busy}
                  >
                    Save profile
                  </button>
                </form>
              </section>
              <Contacts
                settings={settings}
                busy={busy}
                mutate={mutate}
                createLink={(id) =>
                  save(
                    () =>
                      settingsRequest<LinkCode>(
                        `/contacts/${id}/link`,
                        "POST",
                        undefined,
                        lifecycle.current ?? undefined,
                      ),
                    "Link code ready",
                    false,
                  )
                }
                refresh={() =>
                  void save(refresh, "Link status refreshed", false)
                }
              />
              <section
                className="settings-card"
                aria-labelledby="settings-sessions"
              >
                <div className="settings-card-header">
                  <h3 id="settings-sessions">Recent sessions</h3>
                </div>
                {settings.sessions.length ? (
                  <ul className="settings-session-list">
                    {settings.sessions.map((session) => (
                      <li key={session.id}>
                        <details>
                          <summary>
                            {dateTime.format(session.startedAt)}{" "}
                            <span>{outcomes[session.outcome]}</span>
                          </summary>
                          {session.escalation && (
                            <div className="settings-timeline">
                              <p>
                                {session.escalation.reason.replaceAll("_", " ")}{" "}
                                · {session.escalation.status}
                              </p>
                              <ol>
                                {session.escalation.timeline.map((entry) => (
                                  <li
                                    key={`${entry.at}-${entry.event}-${entry.contact}-${entry.channel}`}
                                  >
                                    {time.format(entry.at)} ·{" "}
                                    {entry.event.replaceAll("_", " ")}
                                    {entry.contact ? ` · ${entry.contact}` : ""}
                                    {entry.channel ? ` · ${entry.channel}` : ""}
                                  </li>
                                ))}
                              </ol>
                            </div>
                          )}
                          {session.summary.length > 0 && (
                            <ul className="settings-summary">
                              {session.summary.map((bullet) => (
                                <li key={bullet}>{bullet}</li>
                              ))}
                            </ul>
                          )}
                          {!session.escalation && !session.summary.length && (
                            <p className="safety-muted">
                              No walk events saved.
                            </p>
                          )}
                        </details>
                      </li>
                    ))}
                  </ul>
                ) : (
                  <p className="safety-muted">No walk sessions yet.</p>
                )}
              </section>
            </div>
            <div className="settings-column">
              <section
                className="settings-card"
                aria-labelledby="settings-phrases"
              >
                <div className="settings-card-header">
                  <h3 id="settings-phrases">Private phrases</h3>
                </div>
                <form
                  key={JSON.stringify(settings.phrases)}
                  className="settings-form"
                  onSubmit={(event) => {
                    const values = Object.fromEntries(formValues(event));
                    void mutate("/phrases", "PUT", values);
                  }}
                >
                  <label>
                    Deterrent phrase
                    <input
                      name="deterrent"
                      defaultValue={settings.phrases.deterrent}
                      required
                      minLength={3}
                      maxLength={120}
                    />
                  </label>
                  <label>
                    Friend-alert phrase
                    <input
                      name="alertFriends"
                      defaultValue={settings.phrases.alertFriends}
                      required
                      minLength={3}
                      maxLength={120}
                    />
                  </label>
                  <label>
                    Safe-arrival phrase
                    <input
                      name="end"
                      defaultValue={settings.phrases.end}
                      required
                      minLength={3}
                      maxLength={120}
                    />
                  </label>
                  <button
                    type="submit"
                    className="button primary-button"
                    disabled={busy}
                  >
                    Save phrases
                  </button>
                </form>
              </section>
              <section
                className="settings-card"
                aria-labelledby="settings-memories"
              >
                <div className="settings-card-header">
                  <h3 id="settings-memories">Memories</h3>
                </div>
                {settings.memories.length ? (
                  <ul className="settings-list">
                    {settings.memories.map((memory) => (
                      <li key={memory.id}>
                        <div>
                          <p>{memory.text}</p>
                          <small>
                            {memory.source === "demo"
                              ? "Demo profile"
                              : dateTime.format(memory.createdAt)}
                          </small>
                        </div>
                        <button
                          type="button"
                          className="button secondary-button settings-delete"
                          disabled={busy}
                          aria-label={`Delete memory: ${memory.text}`}
                          onClick={() =>
                            void mutate(`/memories/${memory.id}`, "DELETE")
                          }
                        >
                          Delete
                        </button>
                      </li>
                    ))}
                  </ul>
                ) : (
                  <p className="safety-muted">No memories saved.</p>
                )}
              </section>
            </div>
          </div>
        )}
      </div>
    </dialog>
  );
}
