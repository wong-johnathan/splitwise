import { EventEmitter } from 'events';
import http from 'http';
import { query } from '../../db/pool';
import { broadcastToGroup, initWebSocket } from '../websocket';

jest.mock('../../db/pool', () => ({ query: jest.fn() }));
jest.mock('../auth', () => ({ verifyToken: jest.fn().mockReturnValue({ userId: 1 }) }));
jest.mock('ws', () => ({
  WebSocketServer: require('events').EventEmitter,
  WebSocket: { OPEN: 1 },
}));

class FakeSocket extends EventEmitter {
  subscribedGroups = new Set<number>();
  readyState = 1;
  send = jest.fn();
  close = jest.fn();
}

describe('group WebSocket subscriptions', () => {
  const mockQuery = query as jest.Mock;
  let socket: FakeSocket;

  beforeEach(() => {
    mockQuery.mockReset();
    const server = initWebSocket(http.createServer());
    socket = new FakeSocket();
    server.emit('connection', socket, { url: '/ws?token=fixture-token' });
  });
  afterEach(() => socket.emit('close'));

  async function sendMessage(message: object) {
    socket.emit('message', Buffer.from(JSON.stringify(message)));
    // Allow the asynchronous membership lookup to resolve.
    await new Promise(resolve => setImmediate(resolve));
  }

  it('subscribes verified group members and forwards their group updates', async () => {
    mockQuery.mockResolvedValue({ rows: [{}] });
    await sendMessage({ type: 'subscribe', groupId: 2 });
    expect(mockQuery.mock.calls[0][1]).toEqual([2, 1]);
    broadcastToGroup(2, { type: 'expense_created', data: { expenseId: 7 } });
    expect(socket.send.mock.calls.map(c => JSON.parse(c[0]))).toEqual([
      { type: 'subscribed', groupId: 2 },
      { type: 'expense_created', groupId: 2, data: { expenseId: 7 } },
    ]);
  });

  it('does not activate a subscription if group membership is absent', async () => {
    mockQuery.mockResolvedValue({ rows: [] });
    await sendMessage({ type: 'subscribe', groupId: 2 });
    expect(socket.subscribedGroups.size).toBe(0);
    expect(socket.send.mock.calls.map(c => JSON.parse(c[0]))).toEqual([
      { type: 'subscription_denied', groupId: 2 },
    ]);
  });

  it('cancels a pending membership check when a member unsubscribes', async () => {
    let resolveMembership!: (value: unknown) => void;
    mockQuery.mockReturnValue(new Promise(resolve => { resolveMembership = resolve; }));
    await sendMessage({ type: 'subscribe', groupId: 2 });
    await sendMessage({ type: 'unsubscribe', groupId: 2 });
    resolveMembership({ rows: [{}] });
    await new Promise(resolve => setImmediate(resolve));
    expect(socket.subscribedGroups.size).toBe(0);
    expect(socket.send).not.toHaveBeenCalled();
  });
});
