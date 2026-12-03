import { WebSocketServer, WebSocket } from 'ws';
import http from 'http';
import { verifyToken } from './auth';
import { query } from '../db/pool';

const ACTIVITY_KINDS = [
  'viewing', 'adding_expense', 'editing_expense', 'deleting_expense',
  'recording_payment', 'editing_payment', 'deleting_payment',
] as const;
type ActivityKind = typeof ACTIVITY_KINDS[number];

interface PresenceActivity {
  kind: ActivityKind;
  transactionId?: number;
}

interface PresenceProfile {
  userId: number;
  name: string;
  avatarUrl?: string;
}

interface PresenceMember extends PresenceProfile {
  activities: PresenceActivity[];
}

// One activity per subscribed group per connection. Multiple tabs are
// aggregated into a single online member instead of a list of sockets.
interface WsClient extends WebSocket {
  userId?: number;
  subscribedGroups: Set<number>;
  profiles: Map<number, PresenceProfile>;
  activities: Map<number, PresenceActivity>;
  pendingSubscriptions: Map<number, symbol>;
  alive: boolean;
}

const clients = new Set<WsClient>();
const lastSnapshots = new Map<number, string>();
const HEARTBEAT_MS = 30_000;
const MAX_MESSAGE_BYTES = 4 * 1024;
const MAX_SUBSCRIPTIONS = 32;
const MAX_MEMBER_ACTIVITIES = 12;
const MAX_SNAPSHOT_MEMBERS = 500;
const MAX_NAME_LENGTH = 120;
const MAX_AVATAR_URL_LENGTH = 1024;

function validId(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0 && value <= 2147483647;
}

function parseActivity(value: unknown): PresenceActivity | undefined {
  if (!value || typeof value !== 'object') return;
  const activity = value as Record<string, unknown>;
  if (!ACTIVITY_KINDS.includes(activity.kind as ActivityKind)) return;
  const kind = activity.kind as ActivityKind;
  // Never forward the received object. Only the allowlisted kind and
  // optional transaction ID can leave the connection; no draft data.
  const tracksTransaction = kind === 'editing_expense' || kind === 'deleting_expense'
    || kind === 'editing_payment' || kind === 'deleting_payment';
  if (activity.transactionId !== undefined) {
    if (!tracksTransaction || !validId(activity.transactionId)) return;
    return { kind, transactionId: activity.transactionId };
  }
  return { kind };
}

function activityKey(activity: PresenceActivity): string {
  return `${activity.kind}:${activity.transactionId ?? ''}`;
}

function send(ws: WsClient, message: string) {
  if (ws.readyState !== WebSocket.OPEN) return;
  // A connection may close between the readiness check and the actual send.
  try { ws.send(message); } catch { /* the close/error handlers clean up */ }
}

function publishPresence(groupId: number, newClient?: WsClient) {
  const subscribers = [...clients].filter(client =>
    client.readyState === WebSocket.OPEN && client.subscribedGroups.has(groupId)
  );
  if (!subscribers.length) {
    lastSnapshots.delete(groupId);
    return;
  }

  const members = new Map<number, { profile: PresenceProfile; activities: Map<string, PresenceActivity> }>();
  for (const client of subscribers) {
    const profile = client.profiles.get(groupId);
    const activity = client.activities.get(groupId);
    if (!profile || !activity) continue;
    let member = members.get(profile.userId);
    if (!member) {
      member = { profile, activities: new Map() };
      members.set(profile.userId, member);
    }
    member.activities.set(activityKey(activity), activity);
  }

  // Stable serialization makes duplicate activity updates and an extra tab
  // with the same state cheap: existing subscribers receive no duplicate.
  // Keep snapshots bounded even for exceptionally large groups/many tabs.
  const snapshotMembers: PresenceMember[] = [...members.values()]
    .sort((a, b) => a.profile.userId - b.profile.userId)
    .slice(0, MAX_SNAPSHOT_MEMBERS)
    .map(({ profile, activities }) => ({
      ...profile,
      activities: [...activities.values()]
        .sort((a, b) => Number(a.kind === 'viewing') - Number(b.kind === 'viewing')
          || a.kind.localeCompare(b.kind) || (a.transactionId ?? 0) - (b.transactionId ?? 0))
        .slice(0, MAX_MEMBER_ACTIVITIES),
    }));

  const message = JSON.stringify({
    type: 'presence_snapshot', groupId, data: { members: snapshotMembers },
  });
  if (lastSnapshots.get(groupId) === message) {
    // A duplicate tab still needs its initial snapshot.
    if (newClient) send(newClient, message);
    return;
  }
  lastSnapshots.set(groupId, message);
  for (const client of subscribers) send(client, message);
}

export function initWebSocket(server: http.Server) {
  const wss = new WebSocketServer({ server, path: '/ws', maxPayload: MAX_MESSAGE_BYTES });
  // Keep heartbeat cleanup local to this server instance; saved events and
  // presence still share the application's existing in-process client set.
  const serverClients = new Set<WsClient>();

  function removeClient(ws: WsClient) {
    const removedGroups = [...ws.subscribedGroups];
    ws.pendingSubscriptions.clear();
    ws.subscribedGroups.clear();
    ws.activities.clear();
    ws.profiles.clear();
    serverClients.delete(ws);
    clients.delete(ws);
    for (const groupId of removedGroups) publishPresence(groupId);
  }

  const heartbeat = setInterval(() => {
    for (const ws of serverClients) {
      if (!ws.alive || ws.readyState !== WebSocket.OPEN) {
        removeClient(ws);
        ws.terminate();
        continue;
      }
      ws.alive = false;
      try { ws.ping(); }
      catch {
        removeClient(ws);
        ws.terminate();
      }
    }
  }, HEARTBEAT_MS);
  heartbeat.unref();
  wss.on('close', () => {
    clearInterval(heartbeat);
    for (const ws of serverClients) removeClient(ws);
  });

  wss.on('connection', (ws: WsClient, req) => {
    ws.subscribedGroups = new Set();
    ws.profiles = new Map();
    ws.activities = new Map();
    ws.pendingSubscriptions = new Map();
    ws.alive = true;

    // Auth via query param: ?token=JWT
    const url = new URL(req.url || '', 'http://localhost');
    const token = url.searchParams.get('token');

    if (!token) {
      ws.close(4001, 'Auth required');
      return;
    }

    try {
      const payload = verifyToken(token);
      if (!validId(payload.userId)) throw new Error('Invalid user');
      ws.userId = payload.userId;
    } catch {
      ws.close(4001, 'Invalid token');
      return;
    }

    clients.add(ws);
    serverClients.add(ws);
    ws.on('pong', () => { ws.alive = true; });

    // A subscription is private to the group's members. Track pending checks
    // so a slow DB response cannot restore an unsubscribed group.
    ws.on('message', async (raw) => {
      if (!serverClients.has(ws)) return;
      try {
        const msg = JSON.parse(raw.toString());
        if (!validId(msg.groupId)) return;
        const groupId = msg.groupId;
        if (msg.type === 'unsubscribe') {
          ws.pendingSubscriptions.delete(groupId);
          ws.profiles.delete(groupId);
          ws.activities.delete(groupId);
          if (ws.subscribedGroups.delete(groupId)) publishPresence(groupId);
          return;
        }
        if (msg.type === 'presence_activity') {
          if (!ws.subscribedGroups.has(groupId)) return;
          const activity = parseActivity(msg.activity);
          if (!activity) return;
          const previous = ws.activities.get(groupId);
          if (previous && activityKey(previous) === activityKey(activity)) return;
          ws.activities.set(groupId, activity);
          publishPresence(groupId);
          return;
        }
        if (msg.type !== 'subscribe') return;
        const knownGroup = ws.subscribedGroups.has(groupId) || ws.pendingSubscriptions.has(groupId);
        if (!knownGroup && ws.subscribedGroups.size + ws.pendingSubscriptions.size >= MAX_SUBSCRIPTIONS) {
          send(ws, JSON.stringify({ type: 'subscription_denied', groupId }));
          return;
        }

        const requestId = Symbol();
        ws.pendingSubscriptions.set(groupId, requestId);
        const result = await query(
          `SELECT u.id, u.name, u.avatar_url
           FROM group_members gm JOIN users u ON u.id = gm.user_id
           WHERE gm.group_id = $1 AND gm.user_id = $2`,
          [groupId, ws.userId]
        ).catch(() => null);
        if (ws.pendingSubscriptions.get(groupId) !== requestId || ws.readyState !== WebSocket.OPEN) return;
        ws.pendingSubscriptions.delete(groupId);
        if (!result || result.rows.length === 0) {
          ws.profiles.delete(groupId);
          ws.activities.delete(groupId);
          if (ws.subscribedGroups.delete(groupId)) publishPresence(groupId);
          send(ws, JSON.stringify({ type: 'subscription_denied', groupId }));
          return;
        }

        const row = result.rows[0];
        const avatarUrl = typeof row.avatar_url === 'string' && row.avatar_url.length <= MAX_AVATAR_URL_LENGTH
          ? row.avatar_url : undefined;
        ws.profiles.set(groupId, {
          userId: ws.userId!,
          name: typeof row.name === 'string' && row.name.trim()
            ? row.name.slice(0, MAX_NAME_LENGTH) : 'Member',
          ...(avatarUrl ? { avatarUrl } : {}),
        });
        ws.subscribedGroups.add(groupId);
        if (!ws.activities.has(groupId)) ws.activities.set(groupId, { kind: 'viewing' });
        send(ws, JSON.stringify({ type: 'subscribed', groupId }));
        publishPresence(groupId, ws);
      } catch { /* Malformed messages/failed checks never add a subscription. */ }
    });

    ws.on('close', () => removeClient(ws));
    ws.on('error', () => {
      removeClient(ws);
      ws.terminate();
    });
  });

  return wss;
}

export function broadcastToGroup(groupId: number, event: { type: string; data?: any }) {
  const msg = JSON.stringify({ ...event, groupId });
  for (const client of clients) {
    if (client.subscribedGroups.has(groupId)) send(client, msg);
  }
}
