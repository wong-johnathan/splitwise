import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, renderHook } from '@testing-library/react';
import { useGroupRealtime } from '../use-realtime';

class FakeSocket {
  static sockets: FakeSocket[] = [];
  onopen: (() => void) | null = null;
  onmessage: ((event: { data: string }) => void) | null = null;
  onclose: (() => void) | null = null;
  onerror: (() => void) | null = null;
  send = vi.fn();
  close = vi.fn();
  constructor(public url: string) { FakeSocket.sockets.push(this); }
}

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  FakeSocket.sockets = [];
});

describe('group realtime lifecycle', () => {
  it('cancels a queued reconnect when leaving the group', () => {
    vi.useFakeTimers();
    vi.stubGlobal('WebSocket', FakeSocket);
    const { unmount } = renderHook(() => useGroupRealtime(1, 'demo-token', vi.fn()));
    expect(FakeSocket.sockets).toHaveLength(1);
    act(() => FakeSocket.sockets[0].onclose?.());
    unmount();
    act(() => vi.advanceTimersByTime(30_000));
    expect(FakeSocket.sockets).toHaveLength(1);
  });

  it('reconnects only to the current group and subscribes after connection', () => {
    vi.useFakeTimers();
    vi.stubGlobal('WebSocket', FakeSocket);
    const callback = vi.fn();
    const { rerender } = renderHook(({ id }) => useGroupRealtime(id, 'demo-token', callback), { initialProps: { id: 1 } });
    act(() => FakeSocket.sockets[0].onclose?.());
    rerender({ id: 2 });
    act(() => vi.advanceTimersByTime(2000));
    expect(FakeSocket.sockets).toHaveLength(2);
    act(() => FakeSocket.sockets[1].onopen?.());
    expect(FakeSocket.sockets[1].send).toHaveBeenCalledWith(JSON.stringify({ type: 'subscribe', groupId: 2 }));
    act(() => FakeSocket.sockets[1].onmessage?.({ data: JSON.stringify({ type: 'expense_created', data: { expenseId: 1 } }) }));
    expect(callback).toHaveBeenCalledTimes(1);
  });
});

describe('live group presence', () => {
  const snapshot = {
    type: 'presence_snapshot',
    groupId: 1,
    data: { members: [
      { userId: 1, name: 'Alicia Tan', activities: [{ kind: 'viewing' }] },
      { userId: 2, name: 'Sam Lee', activities: [{ kind: 'editing_expense', transactionId: 8 }] },
    ] },
  };
  const message = (socket: FakeSocket, msg: unknown) =>
    act(() => socket.onmessage?.({ data: JSON.stringify(msg) }));

  it('waits for subscription ack, tracks presence without refetching, and sends declarative activity changes', () => {
    vi.stubGlobal('WebSocket', FakeSocket);
    const callback = vi.fn();
    const { result, rerender } = renderHook(
      ({ activity }) => useGroupRealtime(1, 'token', callback, activity),
      { initialProps: { activity: { kind: 'viewing' } as import('../use-realtime').GroupActivity } },
    );
    const socket = FakeSocket.sockets[0];
    expect(result.current).toEqual({ connectionStatus: 'connecting', onlineMembers: [] });
    act(() => socket.onopen?.());
    expect(result.current.connectionStatus).toBe('connecting');
    rerender({ activity: { kind: 'adding_expense' } });
    expect(FakeSocket.sockets).toHaveLength(1);
    expect(socket.send.mock.calls.map(([data]) => JSON.parse(data))).toEqual([{ type: 'subscribe', groupId: 1 }]);
    message(socket, snapshot);
    expect(result.current.onlineMembers).toEqual([]);
    message(socket, { type: 'subscribed', groupId: 1 });
    expect(result.current.connectionStatus).toBe('connected');
    expect(socket.send).toHaveBeenLastCalledWith(JSON.stringify({
      type: 'presence_activity', groupId: 1, activity: { kind: 'adding_expense' },
    }));

    message(socket, snapshot);
    expect(result.current.onlineMembers).toEqual(snapshot.data.members);
    message(socket, { ...snapshot, groupId: 2 });
    message(socket, { type: 'presence_snapshot', groupId: 1, data: { members: 'bad' } });
    message(socket, { type: 'heartbeat', groupId: 1 });
    expect(result.current.onlineMembers).toEqual(snapshot.data.members);
    expect(callback).not.toHaveBeenCalled();

    rerender({ activity: { kind: 'editing_expense', transactionId: 8, description: 'Private draft', amount: 200 } as import('../use-realtime').GroupActivity });
    expect(socket.send).toHaveBeenLastCalledWith(JSON.stringify({
      type: 'presence_activity', groupId: 1, activity: { kind: 'editing_expense', transactionId: 8 },
    }));
    const sends = socket.send.mock.calls.length;
    rerender({ activity: { kind: 'editing_expense', transactionId: 8 } });
    expect(socket.send).toHaveBeenCalledTimes(sends);
    expect(FakeSocket.sockets).toHaveLength(1);

    message(socket, { type: 'expense_updated', groupId: 1, data: { expenseId: 8 } });
    expect(callback).toHaveBeenCalledTimes(1);
    expect(callback).toHaveBeenCalledWith(expect.objectContaining({ type: 'expense_updated', data: { expenseId: 8 } }));
    const recurringEvent = { type: 'recurring_updated', groupId: 1, data: { scheduleId: 4 } };
    message(socket, recurringEvent);
    expect(callback).toHaveBeenLastCalledWith(recurringEvent);
    message(socket, { ...recurringEvent, data: { scheduleId: -1 } });
    expect(callback).toHaveBeenCalledTimes(2);
  });

  it('clears members after disconnect and re-announces the latest activity on reconnect', () => {
    vi.useFakeTimers();
    vi.stubGlobal('WebSocket', FakeSocket);
    const callback = vi.fn();
    const { result, rerender, unmount } = renderHook(
      ({ activity }) => useGroupRealtime(1, 'token', callback, activity),
      { initialProps: { activity: { kind: 'viewing' } as import('../use-realtime').GroupActivity } },
    );
    const first = FakeSocket.sockets[0];
    act(() => first.onopen?.());
    message(first, { type: 'subscribed', groupId: 1 });
    message(first, snapshot);
    expect(result.current.onlineMembers).toHaveLength(2);
    act(() => first.onclose?.());
    expect(result.current).toEqual({ connectionStatus: 'offline', onlineMembers: [] });
    rerender({ activity: { kind: 'editing_payment', transactionId: 4 } });
    act(() => vi.advanceTimersByTime(1000));
    const second = FakeSocket.sockets[1];
    expect(result.current.connectionStatus).toBe('connecting');
    act(() => second.onopen?.());
    message(second, { type: 'subscribed', groupId: 1 });
    expect(result.current.connectionStatus).toBe('connected');
    expect(callback).toHaveBeenCalledWith({ type: 'reconnected', data: {} });
    expect(second.send).toHaveBeenLastCalledWith(JSON.stringify({
      type: 'presence_activity', groupId: 1, activity: { kind: 'editing_payment', transactionId: 4 },
    }));
    message(second, { type: 'subscribed', groupId: 1 });
    expect(callback).toHaveBeenCalledTimes(1);
    expect(result.current.onlineMembers).toEqual([]);
    message(first, snapshot);
    expect(result.current.onlineMembers).toEqual([]);
    message(second, snapshot);
    expect(result.current.onlineMembers).toHaveLength(2);
    unmount();
    expect(second.close).toHaveBeenCalledTimes(1);
  });

  it('times out a stalled subscription and starts a bounded retry instead of staying falsely connected', () => {
    vi.useFakeTimers();
    vi.stubGlobal('WebSocket', FakeSocket);
    const { result, unmount } = renderHook(() => useGroupRealtime(1, 'token'));
    const first = FakeSocket.sockets[0];
    act(() => first.onopen?.());
    act(() => vi.advanceTimersByTime(15_000));
    expect(first.close).toHaveBeenCalledTimes(1);
    expect(result.current.connectionStatus).toBe('offline');
    act(() => vi.advanceTimersByTime(1000));
    expect(FakeSocket.sockets).toHaveLength(2);
    expect(result.current.connectionStatus).toBe('connecting');
    unmount();
    act(() => vi.advanceTimersByTime(120_000));
    expect(FakeSocket.sockets).toHaveLength(2);
  });

  it('does not leak presence across groups or retry a denied subscription', () => {
    vi.useFakeTimers();
    vi.stubGlobal('WebSocket', FakeSocket);
    const callback = vi.fn();
    const { result, rerender } = renderHook(
      ({ groupId }) => useGroupRealtime(groupId, 'token', callback),
      { initialProps: { groupId: 1 as number | undefined } },
    );
    const first = FakeSocket.sockets[0];
    act(() => first.onopen?.());
    message(first, { type: 'subscribed', groupId: 1 });
    message(first, snapshot);
    rerender({ groupId: 2 });
    expect(result.current).toEqual({ connectionStatus: 'connecting', onlineMembers: [] });
    const second = FakeSocket.sockets[1];
    act(() => second.onopen?.());
    message(second, { type: 'subscription_denied', groupId: 2 });
    expect(result.current).toEqual({ connectionStatus: 'offline', onlineMembers: [] });
    expect(second.close).toHaveBeenCalled();
    act(() => vi.advanceTimersByTime(60_000));
    expect(FakeSocket.sockets).toHaveLength(2);
    expect(callback).not.toHaveBeenCalled();
    rerender({ groupId: undefined });
    expect(result.current).toEqual({ connectionStatus: 'offline', onlineMembers: [] });
  });
});
