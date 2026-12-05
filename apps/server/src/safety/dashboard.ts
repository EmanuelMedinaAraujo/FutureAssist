import { randomUUID } from "node:crypto";
import type {
  ClientMessage,
  EscalationServerMessage,
  WalkLocation,
} from "@night-companion/shared";
import { codePhraseAlert } from "./index.js";
import type { SafetyRuntime } from "./runtime.js";

// The standalone dashboard's voice lifecycle. A companion state machine can
// bind its own session ID and invoke the same hooks directly.
export function createDashboardSafety(runtime: SafetyRuntime) {
  type Dashboard = {
    id?: string;
    send?: (message: EscalationServerMessage) => void;
    unbind?: () => void;
    location?: WalkLocation;
    disconnected?: boolean;
    expire?: ReturnType<typeof setTimeout>;
  };
  const dashboards = new Map<string, Dashboard>();

  return function attach(key: string, send: NonNullable<Dashboard["send"]>) {
    const dashboard = dashboards.get(key) ?? {};
    dashboards.set(key, dashboard);
    const { hooks } = runtime;
    dashboard.send = send;
    clearTimeout(dashboard.expire);

    function bind() {
      if (dashboard.id) dashboard.unbind = runtime.bind(dashboard.id, send);
    }
    bind();
    if (dashboard.id && dashboard.disconnected) hooks.reconnected(dashboard.id);
    dashboard.disconnected = false;

    function start() {
      if (dashboard.id) return;
      dashboard.id = randomUUID();
      hooks.sessionStarted({
        sessionId: dashboard.id,
        userName: runtime.profile().name,
      });
      bind();
      if (dashboard.location)
        hooks.locationUpdate(dashboard.id, dashboard.location);
    }

    function drop() {
      if (!dashboard.id) return;
      dashboard.disconnected = true;
      hooks.connectionLost(dashboard.id);
    }

    return {
      alertOnPhrase() {
        if (dashboard.id) codePhraseAlert(hooks, dashboard.id);
      },
      handle(message: ClientMessage) {
        if (dashboard.send !== send) return;
        const id = dashboard.id;
        switch (message.type) {
          case "voice.state":
            if (message.state === "listening" || message.state === "speaking") {
              if (id && dashboard.disconnected) {
                hooks.reconnected(id);
                dashboard.disconnected = false;
              }
              start();
            } else if (message.state === "ended" && id) {
              if (
                message.reason === "safe_arrival" ||
                message.reason === "user_request"
              ) {
                hooks.sessionEnded(id, message.reason);
                dashboard.id = undefined;
                dashboard.disconnected = false;
                dashboard.unbind = undefined;
              } else drop();
            }
            break;
          case "voice.transcript":
            if (id) runtime.transcript(id, message);
            break;
          case "simulation.drop":
            drop();
            break;
          case "escalation.location": {
            const { x, z, label } = message;
            dashboard.location = { x, z, label };
            if (id) hooks.locationUpdate(id, dashboard.location);
            break;
          }
          case "escalation.request":
            if (id && runtime.hasContact(message.firstName))
              hooks.alertFriends(id, "explicit_request");
            break;
          case "escalation.response":
            if (id) runtime.respond(id, message.id, message.response);
            break;
        }
      },
      disconnect() {
        if (dashboard.send !== send) return;
        dashboard.send = undefined;
        dashboard.unbind?.();
        drop();
        // Keep the dashboard key available through 15 s grace, two passes of
        // up to 100 contacts, and time for replay of the latest phone states.
        dashboard.expire = setTimeout(() => dashboards.delete(key), 3_120_000);
        dashboard.expire.unref();
      },
    };
  };
}
