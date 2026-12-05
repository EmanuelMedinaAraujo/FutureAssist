import { randomUUID } from "node:crypto";
import type { FriendAlert } from "@night-companion/shared";
import type { EscalationChannel } from "./types.js";

export function createSimulatedChannel(
  send: (sessionId: string, alert: FriendAlert) => void,
) {
  type Respond = NonNullable<Parameters<EscalationChannel["alert"]>[2]>;
  const responses = new Map<string, { sessionId: string; respond: Respond }>();
  const channel: EscalationChannel = {
    name: "simulated",
    alert(contact, incident, respond) {
      const alert: FriendAlert = {
        id: randomUUID(),
        incidentId: incident.id,
        contactId: contact.id,
        userName: incident.userName,
        firstName: contact.firstName,
        location: incident.location,
        status: "ringing",
      };
      responses.set(alert.id, { sessionId: incident.sessionId, respond });
      const publish = () => send(incident.sessionId, { ...alert });
      publish();
      return {
        cancel(status) {
          responses.delete(alert.id);
          alert.status = status;
          publish();
        },
        locationUpdate(location) {
          alert.location = location;
          publish();
        },
      };
    },
  };

  return {
    channel,
    respond(sessionId: string, id: string, response: Parameters<Respond>[0]) {
      const pending = responses.get(id);
      if (pending?.sessionId === sessionId) pending.respond(response);
    },
  };
}
