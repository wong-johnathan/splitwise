import { useEffect, useRef } from 'react';

type WsEvent =
  | { type: 'expense_created'; data: { expenseId: number } }
  | { type: 'expense_updated'; data: { expenseId: number } }
  | { type: 'expense_deleted'; data: { expenseId: number } }
  | { type: 'payment_created'; data: { paymentId: number } }
  | { type: 'payment_updated'; data: { paymentId: number } }
  | { type: 'payment_deleted'; data: { paymentId: number } };

/**
 * Hook that opens a WebSocket connection and subscribes to real-time events
 * for the given group. Calls `onEvent` whenever an event arrives.
 *
 * The WebSocket auto-reconnects on disconnect (up to 10 retries with backoff).
 */
export function useGroupRealtime(
  groupId: number | undefined,
  token: string | undefined,
  onEvent: (event: WsEvent) => void
) {
  const onEventRef = useRef(onEvent);
  onEventRef.current = onEvent;

  useEffect(() => {
    if (!groupId || !token) return;
    let disposed = false;
    let socket: WebSocket | null = null;
    let retryTimer: ReturnType<typeof setTimeout> | undefined;
    let retryCount = 0;
    const maxRetries = 10;

    const url = new URL('/ws', import.meta.env.VITE_API_URL || window.location.origin);
    url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
    url.searchParams.set('token', token);

    const connect = () => {
      if (disposed) return;
      const ws = new WebSocket(url.toString());
      socket = ws;
      ws.onopen = () => {
        if (disposed || socket !== ws) return;
        retryCount = 0;
        ws.send(JSON.stringify({ type: 'subscribe', groupId }));
      };
      ws.onmessage = (event) => {
        if (disposed || socket !== ws) return;
        try {
          const msg = JSON.parse(event.data);
          if (msg.type === 'subscribed') return;
          onEventRef.current(msg as WsEvent);
        } catch { /* ignore malformed messages */ }
      };
      ws.onclose = () => {
        if (disposed || socket !== ws) return;
        socket = null;
        if (retryCount < maxRetries) {
          const delay = Math.min(1000 * 2 ** retryCount++, 30000);
          retryTimer = setTimeout(connect, delay);
        }
      };
      ws.onerror = () => ws.close();
    };
    connect();

    return () => {
      disposed = true;
      if (retryTimer !== undefined) clearTimeout(retryTimer);
      if (socket) {
        socket.onopen = socket.onmessage = socket.onerror = socket.onclose = null;
        socket.close();
        socket = null;
      }
    };
  }, [groupId, token]);
}
