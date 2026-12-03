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
