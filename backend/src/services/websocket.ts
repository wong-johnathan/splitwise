import { WebSocketServer, WebSocket } from 'ws';
import http from 'http';
import { verifyToken } from './auth';
import { query } from '../db/pool';

interface WsClient extends WebSocket {
  userId?: number;
  subscribedGroups: Set<number>;
}

const clients = new Set<WsClient>();

export function initWebSocket(server: http.Server) {
  const wss = new WebSocketServer({ server, path: '/ws' });

  wss.on('connection', (ws: WsClient, req) => {
    ws.subscribedGroups = new Set();

    // Auth via query param: ?token=JWT
    const url = new URL(req.url || '', 'http://localhost');
    const token = url.searchParams.get('token');

    if (!token) {
      ws.close(4001, 'Auth required');
      return;
    }

    try {
      const payload = verifyToken(token);
      ws.userId = payload.userId;
    } catch {
      ws.close(4001, 'Invalid token');
      return;
    }

    clients.add(ws);

    // A subscription is private to the group's members. Track pending checks
    // so a slow DB response cannot restore an unsubscribed group.
    const pendingSubscriptions = new Map<number, symbol>();
    ws.on('message', async (raw) => {
      try {
        const msg = JSON.parse(raw.toString());
        if (!Number.isInteger(msg.groupId) || msg.groupId <= 0) return;
        const groupId: number = msg.groupId;
        if (msg.type === 'unsubscribe') {
          pendingSubscriptions.delete(groupId);
          ws.subscribedGroups.delete(groupId);
          return;
        }
        if (msg.type !== 'subscribe') return;
        const requestId = Symbol();
        pendingSubscriptions.set(groupId, requestId);
        const result = await query(
          'SELECT 1 FROM group_members WHERE group_id = $1 AND user_id = $2',
          [groupId, ws.userId]
        ).catch(() => null);
        if (pendingSubscriptions.get(groupId) !== requestId || ws.readyState !== WebSocket.OPEN) return;
        pendingSubscriptions.delete(groupId);
        if (!result || result.rows.length === 0) {
          ws.subscribedGroups.delete(groupId);
          ws.send(JSON.stringify({ type: 'subscription_denied', groupId }));
          return;
        }
        ws.subscribedGroups.add(groupId);
        ws.send(JSON.stringify({ type: 'subscribed', groupId }));
      } catch { /* Malformed messages/failed checks never add a subscription. */ }
    });

    ws.on('close', () => {
      pendingSubscriptions.clear();
      clients.delete(ws);
    });

    ws.on('error', () => {
      pendingSubscriptions.clear();
      clients.delete(ws);
    });
  });

  return wss;
}

export function broadcastToGroup(groupId: number, event: { type: string; data?: any }) {
  const msg = JSON.stringify({ ...event, groupId });
  for (const client of clients) {
    if (client.subscribedGroups.has(groupId) && client.readyState === WebSocket.OPEN) {
      client.send(msg);
    }
  }
}
