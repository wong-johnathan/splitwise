import { useEffect, useRef, useState } from 'react';

export type GroupRealtimeEvent =
  | { type: 'expense_created'; data: { expenseId: number } }
  | { type: 'expense_updated'; data: { expenseId: number } }
  | { type: 'expense_deleted'; data: { expenseId: number } }
  | { type: 'payment_created'; data: { paymentId: number } }
  | { type: 'payment_updated'; data: { paymentId: number } }
  | { type: 'payment_deleted'; data: { paymentId: number } }
  | { type: 'recurring_updated'; data: { scheduleId: number } }
  | { type: 'reconnected'; data: Record<string, never> };

const ACTIVITY_KINDS = [
  'viewing', 'adding_expense', 'editing_expense', 'deleting_expense',
  'recording_payment', 'editing_payment', 'deleting_payment',
] as const;

export type GroupActivity = {
  kind: typeof ACTIVITY_KINDS[number];
  transactionId?: number;
};

export interface PresenceMember {
  userId: number;
  name: string;
  avatarUrl?: string;
  activities: GroupActivity[];
}

export type ConnectionStatus = 'connecting' | 'connected' | 'offline';

interface RealtimeState {
  connectionStatus: ConnectionStatus;
  onlineMembers: PresenceMember[];
}

interface ScopedRealtimeState extends RealtimeState {
  groupId: number | undefined;
  token: string | undefined;
}

const VIEWING: GroupActivity = { kind: 'viewing' };

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function isPositiveId(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0;
}

function isActivityKind(value: unknown): value is GroupActivity['kind'] {
  return typeof value === 'string' && (ACTIVITY_KINDS as readonly string[]).includes(value);
}

function isTransactionActivity(kind: GroupActivity['kind']) {
  return kind === 'editing_expense' || kind === 'deleting_expense' ||
    kind === 'editing_payment' || kind === 'deleting_payment';
}

// Whitelist only the declared activity and, where applicable, its record ID. No
// form fields or unsaved edits should ever be sent with a presence update.
function sanitizeActivity(activity: GroupActivity): GroupActivity {
  if (!isActivityKind(activity.kind)) return VIEWING;
  return isTransactionActivity(activity.kind) && isPositiveId(activity.transactionId)
    ? { kind: activity.kind, transactionId: activity.transactionId }
    : { kind: activity.kind };
}

function parseMembers(data: unknown): PresenceMember[] | null {
  if (!isRecord(data) || !Array.isArray(data.members)) return null;
  const members: PresenceMember[] = [];
  const seen = new Set<number>();
  for (const candidate of data.members) {
    if (!isRecord(candidate) || !isPositiveId(candidate.userId) || typeof candidate.name !== 'string' ||
        !Array.isArray(candidate.activities) || seen.has(candidate.userId)) continue;
    const activities: GroupActivity[] = [];
    const seenActivities = new Set<string>();
    for (const activity of candidate.activities) {
      if (!isRecord(activity) || !isActivityKind(activity.kind)) continue;
      const parsed = sanitizeActivity({
        kind: activity.kind,
        transactionId: isPositiveId(activity.transactionId) ? activity.transactionId : undefined,
      });
      const key = JSON.stringify(parsed);
      if (!seenActivities.has(key)) {
        activities.push(parsed);
        seenActivities.add(key);
      }
    }
    members.push({
      userId: candidate.userId,
      name: candidate.name,
      ...(typeof candidate.avatarUrl === 'string' ? { avatarUrl: candidate.avatarUrl } : {}),
      activities,
    });
    seen.add(candidate.userId);
  }
  return members;
}

function parseTransactionEvent(message: Record<string, unknown>): GroupRealtimeEvent | null {
  if (!isRecord(message.data)) return null;
  switch (message.type) {
    case 'expense_created':
    case 'expense_updated':
    case 'expense_deleted':
      return isPositiveId(message.data.expenseId) ? message as unknown as GroupRealtimeEvent : null;
    case 'payment_created':
    case 'payment_updated':
    case 'payment_deleted':
      return isPositiveId(message.data.paymentId) ? message as unknown as GroupRealtimeEvent : null;
    case 'recurring_updated':
      return isPositiveId(message.data.scheduleId) ? message as unknown as GroupRealtimeEvent : null;
    default:
      return null;
  }
}

/**
 * Subscribe to saved transaction events and the group's ephemeral presence roster.
 * Presence/control traffic is handled separately and never triggers a transaction
 * refresh. Status becomes connected only after the authorized subscribe ack.
 */
export function useGroupRealtime(
  groupId: number | undefined,
  token: string | undefined,
  onEvent?: (event: GroupRealtimeEvent) => void,
  activity: GroupActivity = VIEWING,
): RealtimeState {
  const onEventRef = useRef(onEvent);
  onEventRef.current = onEvent;
  const activityRef = useRef(activity);
  activityRef.current = activity;
  const sendActivityRef = useRef<((value: GroupActivity) => void) | null>(null);
  const [state, setState] = useState<ScopedRealtimeState>(() => ({
    groupId, token,
    connectionStatus: groupId && token ? 'connecting' : 'offline',
    onlineMembers: [],
  }));

  useEffect(() => {
    const update = (connectionStatus: ConnectionStatus, onlineMembers: PresenceMember[] = []) => {
      setState({ groupId, token, connectionStatus, onlineMembers });
    };
    if (!groupId || !token) {
      update('offline');
      return;
    }

    let disposed = false;
    let socket: WebSocket | null = null;
    let subscribedSocket: WebSocket | null = null;
    let retryTimer: ReturnType<typeof setTimeout> | undefined;
    let ackTimer: ReturnType<typeof setTimeout> | undefined;
    let retryCount = 0;
    let everSubscribed = false;
    let denied = false;
    const maxRetries = 10;

    const url = new URL('/ws', import.meta.env.VITE_API_URL || window.location.origin);
    url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
    url.searchParams.set('token', token);

    const clearAckTimer = () => {
      if (ackTimer !== undefined) clearTimeout(ackTimer);
      ackTimer = undefined;
    };

    const detach = (ws: WebSocket) => {
      ws.onopen = ws.onmessage = ws.onerror = ws.onclose = null;
    };

    const close = (ws: WebSocket) => {
      detach(ws);
      try { ws.close(); } catch { /* Socket already disconnected. */ }
    };

    const scheduleRetry = () => {
      if (disposed || denied || retryCount >= maxRetries || retryTimer !== undefined) return;
      const delay = Math.min(1000 * 2 ** retryCount++, 30000);
      retryTimer = setTimeout(() => {
        retryTimer = undefined;
        connect();
      }, delay);
    };

    const disconnect = (ws: WebSocket, shouldClose = false) => {
      if (disposed || socket !== ws) return;
      clearAckTimer();
      socket = null;
      subscribedSocket = null;
      sendActivityRef.current = null;
      update('offline');
      if (shouldClose) close(ws);
      else detach(ws);
      scheduleRetry();
    };

    const connect = () => {
      if (disposed || denied) return;
      update('connecting');
      let ws: WebSocket;
      try { ws = new WebSocket(url.toString()); } catch {
        update('offline');
        scheduleRetry();
        return;
      }

      socket = ws;
      let lastActivityKey: string | undefined;
      // A socket that never opens or never receives its subscribe ack isn't live.
      ackTimer = setTimeout(() => disconnect(ws, true), 15_000);
      ws.onopen = () => {
        if (disposed || socket !== ws) return;
        try { ws.send(JSON.stringify({ type: 'subscribe', groupId })); }
        catch { disconnect(ws, true); }
      };

      ws.onmessage = (event) => {
        if (disposed || socket !== ws) return;
        let message: unknown;
        try { message = JSON.parse(event.data); } catch { return; }
        if (!isRecord(message) || (message.groupId !== undefined && message.groupId !== groupId)) return;

        if (message.type === 'subscription_denied' && message.groupId === groupId) {
          denied = true;
          disconnect(ws, true);
          return;
        }

        if (message.type === 'subscribed' && message.groupId === groupId) {
          if (subscribedSocket === ws) return;
          clearAckTimer();
          retryCount = 0;
          const reconnected = everSubscribed;
          everSubscribed = true;
          subscribedSocket = ws;
          update('connected');
          sendActivityRef.current = (value) => {
            if (disposed || socket !== ws || subscribedSocket !== ws) return;
            const sanitized = sanitizeActivity(value);
            const key = JSON.stringify(sanitized);
            if (key === lastActivityKey) return;
            try {
              ws.send(JSON.stringify({ type: 'presence_activity', groupId, activity: sanitized }));
              lastActivityKey = key;
            } catch {
              disconnect(ws, true);
            }
          };
          sendActivityRef.current(activityRef.current);
          if (reconnected && socket === ws) onEventRef.current?.({ type: 'reconnected', data: {} });
          return;
        }

        if (message.type === 'presence_snapshot') {
          if (subscribedSocket !== ws) return;
          const onlineMembers = parseMembers(message.data);
          if (onlineMembers !== null) update('connected', onlineMembers);
          return;
        }

        const transactionEvent = parseTransactionEvent(message);
        if (transactionEvent) onEventRef.current?.(transactionEvent);
      };

      ws.onclose = () => disconnect(ws);
      ws.onerror = () => disconnect(ws, true);
    };

    connect();

    return () => {
      disposed = true;
      clearAckTimer();
      if (retryTimer !== undefined) clearTimeout(retryTimer);
      sendActivityRef.current = null;
      if (socket) {
        close(socket);
        socket = null;
      }
    };
  }, [groupId, token]);

  // Activity is declarative and independent from the socket lifecycle; changing
  // tabs/dialogs or form state must not reconnect or churn the roster.
  useEffect(() => {
    sendActivityRef.current?.(activityRef.current);
  }, [activity.kind, activity.transactionId]);

  // Prevent displaying a previous group's roster for one render during routing.
  if (state.groupId !== groupId || state.token !== token) {
    return { connectionStatus: groupId && token ? 'connecting' : 'offline', onlineMembers: [] };
  }
  return { connectionStatus: state.connectionStatus, onlineMembers: state.onlineMembers };
}
