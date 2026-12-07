import type { EscalationIncident } from "@night-companion/shared";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  CONTACT_WAIT_MS,
  createSafetyService,
  RECONNECT_GRACE_MS,
} from "./index.js";
import type {
  AlertHandle,
  EscalationChannel,
  EscalationContact,
} from "./types.js";

const contacts: EscalationContact[] = [
  {
    id: "m",
    firstName: "Mom",
    priority: 2,
    enabled: true,
    telegramChatId: null,
  },
  {
    id: "b",
    firstName: "Ben",
    priority: 0,
    enabled: false,
    telegramChatId: null,
  },
  {
    id: "a",
    firstName: "Anna",
    priority: 1,
    enabled: true,
    telegramChatId: null,
  },
];
const loc = { x: 2, z: 5, label: "Garage · 20 m from the elevator" };

function fixture(enabled = contacts, channelNames = ["phone", "telegram"]) {
  const calls: {
    channel: string;
    contact: string;
    respond: Parameters<EscalationChannel["alert"]>[2];
    handle: AlertHandle;
  }[] = [];
  const record = vi.fn<(incident: EscalationIncident) => void>();
  const notify = vi.fn();
  const warn = vi.fn();
  const service = createSafetyService({
    contacts: () => enabled,
    channels: channelNames.map((name) => ({
      name,
      alert(contact, _, respond) {
        const handle = { cancel: vi.fn(), locationUpdate: vi.fn() };
        calls.push({
          contact: contact.firstName,
          channel: name,
          respond,
          handle,
        });
        return handle;
      },
    })),
    clock: {
      now: Date.now,
      schedule(fn, delayMs) {
        const timer = setTimeout(fn, delayMs);
        return () => clearTimeout(timer);
      },
    },
    record,
    notify,
    warn,
  });
  service.sessionStarted({ sessionId: "a", userName: "Lena" });
  return { service, calls, record, notify, warn };
}

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe("safety watchdog", () => {
  it("uses only the simulated channel for a simulator-only walk on a shared server", () => {
    const { service, calls } = fixture(contacts, ["simulated", "telegram"]);
    service.sessionStarted({
      sessionId: "gpt",
      userName: "Lena",
      simulatedOnly: true,
    });
    service.alertFriends("gpt", "code_phrase");
    expect(calls.map(({ channel }) => channel)).toEqual(["simulated"]);
    service.alertFriends("a", "code_phrase");
    expect(calls.map(({ channel }) => channel)).toEqual([
      "simulated",
      "simulated",
      "telegram",
    ]);
    service.stop();
  });

  it("allows reconnect within the grace period and starts a fresh grace on the next loss", () => {
    const { service, calls, record } = fixture();
    service.locationUpdate("a", loc);
    service.connectionLost("a");
    vi.advanceTimersByTime(RECONNECT_GRACE_MS - 1);
    expect(calls).toHaveLength(0);
    service.reconnected("a");
    vi.advanceTimersByTime(1);
    expect(calls).toHaveLength(0);

    service.connectionLost("a");
    vi.advanceTimersByTime(RECONNECT_GRACE_MS - 1);
    service.connectionLost("a");
    vi.advanceTimersByTime(1);
    expect(calls.map(({ contact }) => contact)).toEqual(["Anna", "Anna"]);
    expect(record.mock.lastCall?.[0]).toMatchObject({
      reason: "connection_lost",
      location: loc,
    });
  });

  it("cancels the grace when the user ends a session", () => {
    const { service, record } = fixture();
    service.connectionLost("a");
    service.sessionEnded("a", "safe_arrival");
    vi.advanceTimersByTime(RECONNECT_GRACE_MS);
    service.alertFriends("a", "explicit_request");
    expect(record).not.toHaveBeenCalled();
  });

  it("escalates unanswered silence immediately and deduplicates all simultaneous triggers", () => {
    const { service, calls, record } = fixture();
    service.connectionLost("a");
    service.silenceUnanswered("a");
    service.silenceUnanswered("a");
    expect(record.mock.lastCall?.[0].reason).toBe("no_response");
    // The secret phrase during the same alert upgrades it instead of ringing twice.
    service.alertFriends("a", "code_phrase");
    expect(calls).toHaveLength(2);
    expect(record.mock.lastCall?.[0].reason).toBe("code_phrase");
    vi.advanceTimersByTime(CONTACT_WAIT_MS);
    expect(calls.map(({ contact }) => contact)).toEqual([
      "Anna",
      "Anna",
      "Mom",
      "Mom",
    ]);
    expect(
      record.mock.lastCall?.[0].timeline.filter(
        ({ event }) => event === "started",
      ),
    ).toHaveLength(1);
  });
});

describe("contact chain", () => {
  it("waits exactly 15 seconds per contact and runs two ordered passes", () => {
    const { service, calls, record, warn, notify } = fixture();
    service.alertFriends("a", "code_phrase");
    vi.advanceTimersByTime(CONTACT_WAIT_MS - 1);
    expect(calls).toHaveLength(2);
    vi.advanceTimersByTime(1);
    expect(calls).toHaveLength(4);
    vi.advanceTimersByTime(CONTACT_WAIT_MS * 3);
    expect(calls.map(({ contact, channel }) => [contact, channel])).toEqual([
      ["Anna", "phone"],
      ["Anna", "telegram"],
      ["Mom", "phone"],
      ["Mom", "telegram"],
      ["Anna", "phone"],
      ["Anna", "telegram"],
      ["Mom", "phone"],
      ["Mom", "telegram"],
    ]);
    for (const { handle } of calls)
      expect(handle.cancel).toHaveBeenCalledExactlyOnceWith("timed_out");
    expect(record.mock.lastCall?.[0].status).toBe("unanswered");
    expect(warn).toHaveBeenCalledExactlyOnceWith(expect.stringMatching(/112/));
    expect(notify).not.toHaveBeenCalled();
  });

  it("stops on the first current acknowledgement and resolves without losing history", () => {
    const { service, calls, record, notify } = fixture();
    service.alertFriends("a", "code_phrase");
    service.locationUpdate("a", loc);
    expect(calls[0]?.handle.locationUpdate).toHaveBeenCalledWith(loc);
    calls[0]?.respond("declined");
    expect(calls[0]?.handle.cancel).toHaveBeenCalledExactlyOnceWith("declined");
    expect(calls[1]?.handle.cancel).not.toHaveBeenCalled();
    vi.advanceTimersByTime(CONTACT_WAIT_MS);
    calls[1]?.respond("acknowledged");
    expect(notify).not.toHaveBeenCalled();
    calls[2]?.respond("acknowledged");
    calls[2]?.respond("acknowledged");
    calls[3]?.respond("acknowledged");
    expect(calls[2]?.handle.cancel).toHaveBeenCalledExactlyOnceWith(
      "acknowledged",
    );
    expect(calls[3]?.handle.cancel).toHaveBeenCalledExactlyOnceWith(
      "cancelled",
    );
    expect(notify).toHaveBeenCalledExactlyOnceWith("a", {
      type: "covert",
      text: "[COVERT_ACTION contacts_alerted name=Mom status=acknowledged]",
      acknowledgement: {
        incidentId: record.mock.lastCall?.[0].id,
        firstName: "Mom",
      },
    });
    service.silenceUnanswered("a");
    service.connectionLost("a");
    vi.advanceTimersByTime(CONTACT_WAIT_MS * 4);
    expect(calls).toHaveLength(4);
    service.sessionEnded("a", "user_request");
    expect(record.mock.lastCall?.[0]).toMatchObject({
      status: "resolved",
      timeline: [
        { event: "started" },
        { event: "ringing", contact: "Anna" },
        { event: "declined", contact: "Anna" },
        { event: "timed_out", contact: "Anna" },
        { event: "ringing", contact: "Mom" },
        { event: "acknowledged", contact: "Mom" },
        { event: "resolved" },
      ],
    });
  });

  it("covertly confirms a secret phrase said while a watchdog alert rings", () => {
    const { service, calls, notify, record } = fixture();
    service.silenceUnanswered("a");
    service.alertFriends("a", "code_phrase");
    calls[0]?.respond("acknowledged");
    expect(notify).toHaveBeenCalledExactlyOnceWith("a", {
      type: "covert",
      text: "[COVERT_ACTION contacts_alerted name=Anna status=acknowledged]",
      acknowledgement: {
        incidentId: record.mock.lastCall?.[0].id,
        firstName: "Anna",
      },
    });
  });

  it("starts a new alert when the user repeats the phrase after an answered one", () => {
    const { service, calls, record } = fixture();
    service.silenceUnanswered("a");
    calls[0]?.respond("acknowledged");
    service.alertFriends("a", "code_phrase");
    expect(calls).toHaveLength(4);
    expect(calls[2]?.contact).toBe("Anna");
    expect(record.mock.lastCall?.[0]).toMatchObject({
      reason: "code_phrase",
      status: "alerting",
    });
  });

  it("sends an open confirmation after an explicit request", () => {
    const { service, calls, notify, record } = fixture();
    service.alertFriends("a", "explicit_request");
    calls[1]?.respond("acknowledged");
    expect(notify).toHaveBeenCalledExactlyOnceWith("a", {
      type: "open",
      text: "Anna acknowledged your request.",
      acknowledgement: {
        incidentId: record.mock.lastCall?.[0].id,
        firstName: "Anna",
      },
    });
  });

  it("cancels in-flight alerts on a clean end", () => {
    const { service, calls, record, notify } = fixture();
    service.alertFriends("a", "code_phrase");
    service.sessionEnded("a", "safe_arrival");
    vi.advanceTimersByTime(CONTACT_WAIT_MS);
    calls[0]?.respond("acknowledged");
    expect(calls).toHaveLength(2);
    for (const { handle } of calls)
      expect(handle.cancel).toHaveBeenCalledExactlyOnceWith("cancelled");
    expect(notify).not.toHaveBeenCalled();
    expect(record.mock.lastCall?.[0].status).toBe("resolved");
  });

  it("marks the chain unanswered immediately with no enabled contact", () => {
    const { service, calls, record, warn } = fixture([]);
    service.alertFriends("a", "code_phrase");
    expect(calls).toHaveLength(0);
    expect(record.mock.lastCall?.[0].status).toBe("unanswered");
    expect(warn).toHaveBeenCalledOnce();
  });
});
