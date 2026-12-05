import type { ClientMessage, ServerMessage } from "@night-companion/shared";
import { useCallback, useEffect, useRef, useState } from "react";

export function useConnection() {
  const [connected, setConnected] = useState(false);
  const socketRef = useRef<WebSocket>(null);
  const pending = useRef<string[]>([]);
  const send = useCallback((message: ClientMessage) => {
    const raw = JSON.stringify(message);
    const socket = socketRef.current;
    if (socket?.readyState === WebSocket.OPEN) socket.send(raw);
    else pending.current = [...pending.current.slice(-31), raw];
  }, []);

  useEffect(() => {
    const url = new URL("/ws", window.location.href);
    url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
    let socket: WebSocket;
    let reconnect: number | undefined;

    function connect() {
      socket = new WebSocket(url);
      socketRef.current = socket;
      socket.addEventListener("open", () => {
        setConnected(true);
        for (const raw of pending.current.splice(0)) socket.send(raw);
      });
      socket.addEventListener("message", (event) => {
        try {
          const message = JSON.parse(event.data) as ServerMessage;
          if (
            message.type === "heartbeat" &&
            socket.readyState === WebSocket.OPEN
          ) {
            const heartbeat: ClientMessage = {
              type: "heartbeat",
              timestamp: message.timestamp,
            };
            socket.send(JSON.stringify(heartbeat));
          }
        } catch {
          // Ignore messages that do not match the text protocol.
        }
      });
      socket.onclose = () => {
        setConnected(false);
        reconnect = window.setTimeout(connect, 2000);
      };
    }

    connect();
    return () => {
      window.clearTimeout(reconnect);
      socket.onclose = null;
      socket.close();
      socketRef.current = null;
    };
  }, []);

  return { connected, send };
}
