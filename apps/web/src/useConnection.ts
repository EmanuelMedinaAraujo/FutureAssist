import type {
  ClientMessage,
  ServerMessage,
  VoiceProviderName,
} from "@night-companion/shared";
import { useCallback, useEffect, useRef, useState } from "react";

export function useConnection(provider: VoiceProviderName) {
  const [connected, setConnected] = useState(false);
  const [resumeKey] = useState(() => crypto.randomUUID());
  const socketRef = useRef<WebSocket>(null);
  const listeners = useRef(new Set<(message: ServerMessage) => void>());
  const send = useCallback((message: ClientMessage) => {
    const socket = socketRef.current;
    if (socket?.readyState !== WebSocket.OPEN) return false;
    socket.send(JSON.stringify(message));
    return true;
  }, []);
  const subscribe = useCallback(
    (listener: (message: ServerMessage) => void) => {
      listeners.current.add(listener);
      return () => {
        listeners.current.delete(listener);
      };
    },
    [],
  );

  useEffect(() => {
    const url = new URL("/ws", window.location.href);
    url.searchParams.set("resume", resumeKey);
    url.searchParams.set("provider", provider);
    url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
    let socket: WebSocket;
    let reconnect: number | undefined;

    function connect() {
      socket = new WebSocket(url);
      socketRef.current = socket;
      socket.addEventListener("open", () => {
        setConnected(true);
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
          for (const listener of listeners.current) listener(message);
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
  }, [resumeKey, provider]);

  return {
    clientId: resumeKey,
    provider,
    connected,
    send,
    subscribe,
    disconnect: () => socketRef.current?.close(),
  };
}
