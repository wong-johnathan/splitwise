import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { api } from '@/api/client';
import AddMemberDialog from '../AddMemberDialog';

vi.mock('@/api/client', () => ({
  api: { searchUsers: vi.fn(), addGroupMember: vi.fn() },
  ApiError: class ApiError extends Error {},
}));

const alice = { id: 2, name: 'Alice', email: 'alice@example.com' };
const bob = { id: 3, name: 'Bob', email: 'bob@example.com' };
const props = () => ({ groupId: 1, onClose: vi.fn(), onAdded: vi.fn() });

describe('AddMemberDialog search and add states', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    vi.mocked(api.searchUsers).mockResolvedValue({ users: [] });
  });

  it('does not fetch other users for an empty query', async () => {
    render(<AddMemberDialog {...props()} />);
    await act(() => new Promise<void>((resolve) => setTimeout(resolve, 350)));
    expect(api.searchUsers).not.toHaveBeenCalled();
    expect(screen.getByText('Type to search users')).toBeVisible();
  });

  it('hides users already in the group and blocks other additions while saving', async () => {
    vi.mocked(api.searchUsers).mockResolvedValue({ users: [alice, bob, { id: 4, name: 'Cara', email: 'cara@example.com' }] });
    let finish!: (value: { member: any }) => void;
    vi.mocked(api.addGroupMember).mockImplementation(() => new Promise((resolve) => { finish = resolve; }));
    const p = props();
    render(<AddMemberDialog {...p} existingMemberIds={[alice.id]} />);
    fireEvent.change(screen.getByRole('searchbox', { name: 'Search by name or email' }), { target: { value: 'a' } });
    const bobButton = await screen.findByRole('button', { name: /Bob/ });
    expect(screen.queryByText('Alice')).not.toBeInTheDocument();
    const caraButton = screen.getByRole('button', { name: /Cara/ });
    fireEvent.click(bobButton);
    expect(caraButton).toBeDisabled();
    expect(api.addGroupMember).toHaveBeenCalledWith(1, bob.id);
    await act(() => finish({ member: bob }));
    expect(p.onAdded).toHaveBeenCalledOnce();
    expect(p.onClose).toHaveBeenCalledOnce();
  });

  it('ignores a response for an older search query', async () => {
    let finishOlder!: (value: { users: any[] }) => void;
    vi.mocked(api.searchUsers).mockImplementation((search) => search === 'ali'
      ? new Promise((resolve) => { finishOlder = resolve; })
      : Promise.resolve({ users: [bob] }));
    render(<AddMemberDialog {...props()} />);
    const input = screen.getByRole('searchbox', { name: 'Search by name or email' });
    fireEvent.change(input, { target: { value: 'ali' } });
    await waitFor(() => expect(api.searchUsers).toHaveBeenCalledWith('ali'));
    fireEvent.change(input, { target: { value: 'bob' } });
    expect(await screen.findByText('Bob')).toBeVisible();
    await act(() => finishOlder({ users: [alice] }));
    expect(screen.getByText('Bob')).toBeVisible();
    expect(screen.queryByText('Alice')).not.toBeInTheDocument();
  });

  it('shows retry after a failed search instead of an empty result', async () => {
    vi.mocked(api.searchUsers).mockRejectedValueOnce(new Error('network down')).mockResolvedValueOnce({ users: [alice] });
    render(<AddMemberDialog {...props()} />);
    fireEvent.change(screen.getByRole('searchbox', { name: 'Search by name or email' }), { target: { value: 'ali' } });
    const retry = await screen.findByRole('button', { name: 'Retry search' });
    expect(screen.queryByText('No users found')).not.toBeInTheDocument();
    fireEvent.click(retry);
    expect(await screen.findByText('Alice')).toBeVisible();
  });
});
