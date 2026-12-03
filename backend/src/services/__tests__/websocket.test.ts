import { EventEmitter } from 'events';
import http from 'http';
import { WebSocketServer } from 'ws';
import { query } from '../../db/pool';
import { verifyToken } from '../auth';
import { broadcastToGroup, initWebSocket } from '../websocket';

jest.mock('../../db/pool', () => ({ query: jest.fn() }));
jest.mock('../auth', () => ({ verifyToken: jest.fn() }));
jest.mock('ws', () => ({
  WebSocketServer: require('events').EventEmitter,
  WebSocket: { OPEN: 1 },
}));

class FakeSocket extends EventEmitter {
  subscribedGroups = new Set<number>();
  readyState = 1;
  send = jest.fn();
  close = jest.fn(() => {
    this.readyState = 3;
    this.emit('close');
  });
  ping = jest.fn();
  terminate = jest.fn(() => this.close());

  messages() {
    return this.send.mock.calls.map(c => JSON.parse(c[0]));
  }

  snapshots() {
    return this.messages().filter(m => m.type === 'presence_snapshot');
  }
}

const alice = { userId: 1, name: 'Alice', avatarUrl: 'https://example.com/avatar-alice.png' };
const bob = { userId: 2, name: 'Bob' };
const viewing = { kind: 'viewing' };

describe('group WebSocket subscriptions and presence', () => {
  const mockQuery = query as jest.Mock;
  const mockVerifyToken = verifyToken as jest.Mock;
  let server: WebSocketServer;
  let socket: FakeSocket;
  let sockets: FakeSocket[];

  function connect(userId: number) {
    mockVerifyToken.mockReturnValueOnce({ userId });
    const connection = new FakeSocket();
    sockets.push(connection);
    server.emit('connection', connection, { url: '/ws?token=fixture-token' });
    return connection;
  }

  beforeEach(() => {
    jest.useFakeTimers({ doNotFake: ['setImmediate'] });
    mockQuery.mockReset().mockImplementation(async (_sql, [_group, userId]) => ({
      rows: userId === 1
        ? [{ id: 1, name: alice.name, avatar_url: alice.avatarUrl }]
        : [{ id: 2, name: bob.name, avatar_url: null }],
    }));
    mockVerifyToken.mockReset();
    server = initWebSocket(http.createServer());
    sockets = [];
    socket = connect(1);
  });
  afterEach(() => {
    for (const connection of sockets) connection.close();
    server.emit('close');
    jest.useRealTimers();
  });

  async function sendMessage(message: object, connection = socket) {
    connection.emit('message', Buffer.from(JSON.stringify(message)));
    // Allow the asynchronous membership lookup to resolve.
    await new Promise(resolve => setImmediate(resolve));
  }

  async function subscribe(connection = socket, groupId = 2) {
    await sendMessage({ type: 'subscribe', groupId }, connection);
  }

  it('subscribes verified group members with trusted profiles and forwards saved group updates', async () => {
    await subscribe();
    expect(mockQuery.mock.calls[0][1]).toEqual([2, 1]);
    broadcastToGroup(2, { type: 'expense_created', data: { expenseId: 7, revision: 1 } });
    expect(socket.messages()).toEqual([
      { type: 'subscribed', groupId: 2 },
      { type: 'presence_snapshot', groupId: 2, data: { members: [{ ...alice, activities: [viewing] }] } },
      { type: 'expense_created', groupId: 2, data: { expenseId: 7, revision: 1 } },
    ]);
  });

  it('does not activate a subscription if group membership is absent', async () => {
    mockQuery.mockResolvedValue({ rows: [] });
    await subscribe();
    expect(socket.subscribedGroups.size).toBe(0);
    expect(socket.messages()).toEqual([{ type: 'subscription_denied', groupId: 2 }]);
  });

  it('cancels a pending membership check when a member unsubscribes', async () => {
    let resolveMembership!: (value: unknown) => void;
    mockQuery.mockReturnValue(new Promise(resolve => { resolveMembership = resolve; }));
    await subscribe();
    await sendMessage({ type: 'unsubscribe', groupId: 2 });
    resolveMembership({ rows: [{ id: 1, name: alice.name }] });
    await new Promise(resolve => setImmediate(resolve));
    expect(socket.subscribedGroups.size).toBe(0);
    expect(socket.send).not.toHaveBeenCalled();
  });

  it('aggregates multiple tabs into one member with unique activities and no duplicate broadcasts', async () => {
    await subscribe();
    const second = connect(2);
    await subscribe(second);
    expect(socket.snapshots().at(-1).data.members).toEqual([
      { ...alice, activities: [viewing] },
      { ...bob, activities: [viewing] },
    ]);
    const snapshotCount = socket.snapshots().length;
    const extraTab = connect(2);
    await subscribe(extraTab);
    expect(socket.snapshots()).toHaveLength(snapshotCount);
    expect(extraTab.snapshots().at(-1).data.members).toHaveLength(2);

    await sendMessage({
      type: 'presence_activity', groupId: 2,
      activity: { kind: 'editing_expense', transactionId: 7, description: 'private unsaved draft' },
      name: 'Ignored client-supplied name',
    }, extraTab);
    const editing = { kind: 'editing_expense', transactionId: 7 };
    expect(socket.snapshots().at(-1).data.members).toEqual([
      { ...alice, activities: [viewing] }, { ...bob, activities: [editing, viewing] },
    ]);
    const afterChange = socket.snapshots().length;
    await sendMessage({ type: 'presence_activity', groupId: 2, activity: editing }, extraTab);
    expect(socket.snapshots()).toHaveLength(afterChange);
    await sendMessage({ type: 'presence_activity', groupId: 2, activity: editing }, second);
    expect(socket.snapshots().at(-1).data.members[1]).toEqual({ ...bob, activities: [editing] });
    const afterBothEditing = socket.snapshots().length;
    second.close();
    expect(socket.snapshots()).toHaveLength(afterBothEditing);
    extraTab.close();
    expect(socket.snapshots().at(-1).data.members).toEqual([{ ...alice, activities: [viewing] }]);
  });

  it('scopes presence snapshots to subscribed groups and removes presence on unsubscribe', async () => {
    await subscribe();
    const sameGroup = connect(2);
    await subscribe(sameGroup);
    const otherGroup = connect(1);
    await subscribe(otherGroup, 8);
    const otherSnapshots = otherGroup.snapshots().length;
    await sendMessage({ type: 'presence_activity', groupId: 2, activity: { kind: 'adding_expense' } }, sameGroup);
    expect(otherGroup.snapshots()).toHaveLength(otherSnapshots);
    expect(socket.snapshots().at(-1).data.members[1].activities).toEqual([{ kind: 'adding_expense' }]);
    await sendMessage({ type: 'unsubscribe', groupId: 2 }, sameGroup);
    expect(socket.snapshots().at(-1).data.members).toEqual([{ ...alice, activities: [viewing] }]);
  });

  it('ignores malformed activities and accepts an activity only after subscription', async () => {
    await sendMessage({ type: 'presence_activity', groupId: 2, activity: { kind: 'recording_payment' } });
    expect(socket.snapshots()).toHaveLength(0);
    await subscribe();
    await sendMessage({ type: 'presence_activity', groupId: 2, activity: { kind: 'unknown' } });
    await sendMessage({ type: 'presence_activity', groupId: 2, activity: { kind: 'editing_payment', transactionId: -1 } });
    await sendMessage({ type: 'presence_activity', groupId: 2, activity: { kind: 'viewing', transactionId: 7 } });
    expect(socket.snapshots()).toHaveLength(1);
    await sendMessage({ type: 'presence_activity', groupId: 2, activity: { kind: 'recording_payment' } });
    expect(socket.snapshots().at(-1).data.members[0].activities).toEqual([{ kind: 'recording_payment' }]);
  });

  it('removes stale sockets with protocol heartbeats without removing responsive members', async () => {
    await subscribe();
    const stale = connect(2);
    await subscribe(stale);
    jest.advanceTimersByTime(30_000);
    expect(socket.ping).toHaveBeenCalledTimes(1);
    expect(stale.ping).toHaveBeenCalledTimes(1);
    socket.emit('pong');
    jest.advanceTimersByTime(30_000);
    expect(stale.terminate).toHaveBeenCalledTimes(1);
    expect(socket.terminate).not.toHaveBeenCalled();
    expect(socket.snapshots().at(-1).data.members).toEqual([{ ...alice, activities: [viewing] }]);
  });
});
