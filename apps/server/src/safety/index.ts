import { randomUUID } from "node:crypto";
import {
  type EscalationIncident,
  type EscalationReason,
  formatCovertAction,
  type SafetyHooks,
  type SafetyNotice,
  type WalkLocation,
} from "@night-companion/shared";
import type {
  AlertHandle,
  AlertResolution,
  EscalationChannel,
  EscalationContact,
  SafetyClock,
} from "./types.js";

export const RECONNECT_GRACE_MS = 15_000;
export const CONTACT_WAIT_MS = 15_000;
const PASSES = 2;

const realClock: SafetyClock = {
  now: Date.now,
  schedule(fn, delayMs) {
    const timer = setTimeout(fn, delayMs);
    timer.unref();
    return () => clearTimeout(timer);
  },
};

type Attempt = {
  stopTimer?: () => void;
  handles: Map<string, AlertHandle>;
  offered: Set<string>;
};

type Walk = {
  userName: string;
  simulatedOnly: boolean;
  location?: WalkLocation;
  stopGrace?: () => void;
  incident?: EscalationIncident;
  attempt?: Attempt;
};

export function createSafetyService({
  contacts,
  channels,
  clock = realClock,
  notify,
  record = () => undefined,
  warn = console.warn,
}: {
  contacts: () => EscalationContact[];
  channels: readonly EscalationChannel[];
  clock?: SafetyClock;
  notify: (sessionId: string, notice: SafetyNotice) => void;
  record?: (incident: EscalationIncident) => void;
  warn?: (message: string) => void;
}) {
  const walks = new Map<string, Walk>();

  function log(
    incident: EscalationIncident,
    event: EscalationIncident["timeline"][number]["event"],
    contact?: string,
    channel?: string,
  ) {
    incident.timeline.push({ at: clock.now(), event, contact, channel });
    record(structuredClone(incident));
  }

  function cancelAttempt(walk: Walk, status: AlertResolution, via?: string) {
    const attempt = walk.attempt;
    walk.attempt = undefined;
    attempt?.stopTimer?.();
    for (const [channel, handle] of attempt?.handles ?? []) {
      handle.cancel(via && via !== channel ? "cancelled" : status);
    }
  }

  function escalate(
    sessionId: string,
    reason: EscalationReason,
    firstName?: string,
  ) {
    const walk = walks.get(sessionId);
    if (!walk) return;
    const spoken = reason === "code_phrase" || reason === "explicit_request";
    if (walk.incident?.status === "alerting") {
      // Contacts are already being alerted. A secret phrase said now still
      // counts: the acknowledgement must come back covertly.
      if (spoken && walk.incident.reason !== reason) {
        walk.incident.reason = reason;
        record(structuredClone(walk.incident));
      }
      return;
    }
    // After an earlier alert was answered, only the user can start another.
    if (walk.incident && !spoken) return;
    walk.stopGrace?.();
    walk.stopGrace = undefined;
    const incident: EscalationIncident = {
      id: randomUUID(),
      sessionId,
      userName: walk.userName,
      reason,
      location: walk.location,
      status: "alerting",
      timeline: [],
    };
    walk.incident = incident;
    log(incident, "started");
    const ordered = contacts()
      .filter((contact) => contact.enabled)
      .sort((a, b) => a.priority - b.priority);
    if (firstName) {
      const named = ordered.findIndex(
        (contact) =>
          contact.firstName.toLowerCase() === firstName.toLowerCase(),
      );
      if (named > 0) ordered.unshift(...ordered.splice(named, 1));
    }
    let next = 0;

    function ring() {
      if (!walk) return;
      const target = ordered[next % ordered.length];
      if (!target || next >= ordered.length * PASSES) {
        incident.status = "unanswered";
        log(incident, "unanswered");
        warn(
          "Escalation unanswered. A real product would contact 112 or a monitoring centre.",
        );
        return;
      }

      const contact = target;
      next++;
      const attempt: Attempt = { handles: new Map(), offered: new Set() };
      walk.attempt = attempt;
      log(incident, "ringing", contact.firstName);
      attempt.stopTimer = clock.schedule(() => {
        if (walk.attempt !== attempt) return;
        cancelAttempt(walk, "timed_out");
        log(incident, "timed_out", contact.firstName);
        ring();
      }, CONTACT_WAIT_MS);

      for (const channel of channels) {
        if (walk.simulatedOnly && channel.name !== "simulated") continue;
        attempt.offered.add(channel.name);
        let answered: "acknowledged" | "declined" | undefined;
        function respond(response: "acknowledged" | "declined") {
          if (
            !walk ||
            walk.attempt !== attempt ||
            !attempt.offered.delete(channel.name)
          )
            return;
          answered = response;
          if (response === "declined") {
            attempt.handles.get(channel.name)?.cancel("declined");
            attempt.handles.delete(channel.name);
            log(incident, "declined", contact.firstName, channel.name);
            return;
          }
          incident.status = "acknowledged";
          cancelAttempt(walk, "acknowledged", channel.name);
          log(incident, "acknowledged", contact.firstName, channel.name);
          const acknowledgement = {
            incidentId: incident.id,
            firstName: contact.firstName,
          };
          if (incident.reason === "code_phrase") {
            notify(sessionId, {
              type: "covert",
              acknowledgement,
              text: formatCovertAction({
                type: "contacts_alerted",
                name: contact.firstName,
                status: "acknowledged",
              }),
            });
          } else if (incident.reason === "explicit_request") {
            notify(sessionId, {
              type: "open",
              acknowledgement,
              text: `${contact.firstName} acknowledged your request.`,
            });
          }
        }

        try {
          const handle = channel.alert(
            contact,
            structuredClone(incident),
            respond,
          );
          if (handle) {
            if (answered) handle.cancel(answered);
            else attempt.handles.set(channel.name, handle);
          } else {
            attempt.offered.delete(channel.name);
          }
        } catch {
          attempt.offered.delete(channel.name);
          warn(`Could not send escalation through ${channel.name}.`);
        }
        if (walk.attempt !== attempt) break;
      }
    }

    ring();
  }

  const hooks: SafetyHooks = {
    sessionStarted({ sessionId, userName, simulatedOnly = false }) {
      if (!walks.has(sessionId))
        walks.set(sessionId, { userName, simulatedOnly });
    },
    sessionEnded(sessionId, reason) {
      const walk = walks.get(sessionId);
      if (!walk) return;
      walks.delete(sessionId);
      walk.stopGrace?.();
      cancelAttempt(walk, "cancelled");
      if (
        walk.incident &&
        (reason === "safe_arrival" || reason === "user_request")
      ) {
        walk.incident.status = "resolved";
        log(walk.incident, "resolved");
      }
    },
    connectionLost(sessionId) {
      const walk = walks.get(sessionId);
      if (!walk || walk.stopGrace || walk.incident) return;
      walk.stopGrace = clock.schedule(
        () => escalate(sessionId, "connection_lost"),
        RECONNECT_GRACE_MS,
      );
    },
    reconnected(sessionId) {
      const walk = walks.get(sessionId);
      walk?.stopGrace?.();
      if (walk) walk.stopGrace = undefined;
    },
    silenceUnanswered: (sessionId) => escalate(sessionId, "no_response"),
    alertFriends: escalate,
    locationUpdate(sessionId, location) {
      const walk = walks.get(sessionId);
      if (!walk) return;
      walk.location = location;
      if (walk.incident?.status === "alerting")
        walk.incident.location = location;
      for (const handle of walk.attempt?.handles.values() ?? [])
        handle.locationUpdate?.(location);
    },
  };

  return {
    ...hooks,
    forget(sessionId: string) {
      const walk = walks.get(sessionId);
      if (!walk) return;
      walk.stopGrace?.();
      cancelAttempt(walk, "cancelled");
      walks.delete(sessionId);
    },
    stop() {
      for (const walk of walks.values()) {
        walk.stopGrace?.();
        cancelAttempt(walk, "cancelled");
      }
      walks.clear();
    },
  };
}
