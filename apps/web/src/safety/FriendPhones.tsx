import type { AlertStatus, FriendAlert } from "@night-companion/shared";
import { useEffect, useState } from "react";
import type { useConnection } from "../useConnection";

const statuses: Record<AlertStatus, string> = {
  ringing: "Ringing",
  acknowledged: "Acknowledged",
  declined: "Declined",
  timed_out: "No answer",
  cancelled: "Alert closed",
};

export function useFriendPhones({
  subscribe,
}: ReturnType<typeof useConnection>) {
  const [{ alerts }, setPhones] = useState<{
    alerts: FriendAlert[];
    sessionId?: string;
  }>({ alerts: [] });
  useEffect(
    () =>
      subscribe((message) => {
        if (message.type === "session.state") {
          setPhones((previous) =>
            previous.sessionId === message.sessionId
              ? previous
              : { alerts: [], sessionId: message.sessionId },
          );
        }
        if (message.type !== "escalation.phone") return;
        const { alert } = message;
        setPhones((previous) => ({
          ...previous,
          alerts: [
            ...previous.alerts.filter(
              (item) =>
                item.incidentId === alert.incidentId &&
                item.contactId !== alert.contactId,
            ),
            alert,
          ],
        }));
      }),
    [subscribe],
  );
  return alerts;
}

export function FriendPhones({
  alerts,
  connection,
  close,
}: {
  alerts: FriendAlert[];
  connection: ReturnType<typeof useConnection>;
  close: () => void;
}) {
  return (
    <section className="friend-phones" aria-labelledby="friends-title">
      <div className="friend-phones-header">
        <h2 id="friends-title">Friends’ phones</h2>
        <button
          type="button"
          className="button secondary-button safety-icon-button"
          onClick={close}
          aria-label="Close friends’ phones"
        >
          ×
        </button>
      </div>
      {alerts.length === 0 && (
        <p className="safety-muted">Waiting for a walk alert.</p>
      )}
      <div className="friend-phone-stack">
        {alerts.map((alert) => (
          <article
            className="friend-phone"
            data-status={alert.status}
            key={alert.contactId}
            aria-label={`${alert.firstName}’s phone`}
          >
            <div className="friend-phone-top">
              <h3>{alert.firstName}</h3>
              <span className="friend-phone-status" role="status">
                {statuses[alert.status]}
              </span>
            </div>
            <p className="friend-phone-message">
              {alert.userName}’s walk needs attention
            </p>
            <p className="friend-phone-location">
              {alert.location?.label ?? "Waiting for a location update"}
            </p>
            {alert.status === "ringing" && (
              <div className="friend-phone-actions">
                <button
                  type="button"
                  className="button friend-answer"
                  disabled={!connection.connected}
                  onClick={() =>
                    connection.send({
                      type: "escalation.response",
                      id: alert.id,
                      response: "acknowledged",
                    })
                  }
                >
                  Acknowledge
                </button>
                <button
                  type="button"
                  className="button secondary-button"
                  disabled={!connection.connected}
                  onClick={() =>
                    connection.send({
                      type: "escalation.response",
                      id: alert.id,
                      response: "declined",
                    })
                  }
                >
                  Decline
                </button>
              </div>
            )}
          </article>
        ))}
      </div>
    </section>
  );
}
