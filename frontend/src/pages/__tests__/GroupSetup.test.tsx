import { fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { api } from '@/api/client';
import NewGroup from '../NewGroup';
import ActivityLogsPage from '../ActivityLogs';

vi.mock('@/api/client', () => ({
  api: { createGroup: vi.fn(), searchUsers: vi.fn(), getActivityLogs: vi.fn(), getGroup: vi.fn() },
  ApiError: class ApiError extends Error {},
}));
vi.mock('@/components/layout/Navbar', () => ({ default: () => null }));
vi.mock('@/hooks/use-auth', () => ({ useAuth: () => ({ user: { id: 1, name: 'Me' } }) }));

const created = { id: 1, action_type: 'created', actor_name: 'Bob', entity_type: 'expense', description: 'added dinner', created_at: '2026-11-29T10:00:00Z' };
const deleted = { id: 2, action_type: 'deleted', actor_name: 'Alice', entity_type: 'payment', description: 'deleted settlement', created_at: '2026-11-30T14:00:00Z' };
function renderActivity() {
  render(<MemoryRouter initialEntries={['/groups/1/activity']}><Routes><Route path='/groups/:groupId/activity' element={<ActivityLogsPage />} /></Routes></MemoryRouter>);
}

describe('New group setup', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    vi.mocked(api.searchUsers).mockResolvedValue({ users: [{ id: 2, name: 'Alice', email: 'alice@example.com' }] });
  });
  it('labels fields and explains member selection and currency settings', async () => {
    render(<MemoryRouter><NewGroup /></MemoryRouter>);
    expect(screen.getByLabelText('Group Name *')).toBeVisible();
    expect(screen.getByLabelText('Description (optional)')).toBeVisible();
    expect(screen.getByLabelText('Base Currency')).toBeVisible();
    expect(screen.getByRole('switch', { name: /Multi-currency expenses/ })).toBeVisible();
    expect(screen.getByText(/You are automatically included/)).toBeVisible();
    fireEvent.change(screen.getByRole('searchbox', { name: 'Add Members (optional)' }), { target: { value: 'ali' } });
    fireEvent.click(await screen.findByRole('button', { name: /Alice/ }));
    expect(screen.getByText('2 members including you')).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: 'Remove Alice' }));
    expect(screen.getByText('1 member including you')).toBeVisible();
  });

  it('can recover from member search errors without losing the group name', async () => {
    vi.mocked(api.searchUsers).mockRejectedValueOnce(new Error('offline'));
    render(<MemoryRouter><NewGroup /></MemoryRouter>);
    const name = screen.getByLabelText('Group Name *');
    fireEvent.change(name, { target: { value: 'Bali' } });
    fireEvent.change(screen.getByRole('searchbox', { name: 'Add Members (optional)' }), { target: { value: 'ali' } });
    fireEvent.click(await screen.findByRole('button', { name: 'Retry search' }));
    expect(await screen.findByText('Alice')).toBeVisible();
    expect(name).toHaveValue('Bali');
  });
});

describe('Activity log', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    vi.mocked(api.getGroup).mockResolvedValue({ group: { id: 1, name: 'Bali' }, balances: [], debts: [], members: [] });
    vi.mocked(api.getActivityLogs).mockResolvedValue({ activityLogs: [created, deleted] });
  });
  it('distinguishes load failures and retries them', async () => {
    vi.mocked(api.getActivityLogs).mockRejectedValueOnce(new Error('offline'));
    renderActivity();
    expect(await screen.findByRole('alert')).toHaveTextContent(/activity/i);
    expect(screen.queryByText('No activity yet')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(await screen.findByText('added dinner', { exact: false })).toBeVisible();
  });
  it('filters activity by action and search and offers to clear empty filters', async () => {
    renderActivity();
    expect(await screen.findByText('added dinner', { exact: false })).toBeVisible();
    fireEvent.change(screen.getByLabelText('Action'), { target: { value: 'deleted' } });
    expect(screen.queryByText('added dinner', { exact: false })).not.toBeInTheDocument();
    expect(screen.getByText('deleted settlement', { exact: false })).toBeVisible();
    fireEvent.change(screen.getByRole('searchbox', { name: 'Search activity' }), { target: { value: 'nobody' } });
    expect(screen.getByText('No matching activity')).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: 'Clear filters' }));
    expect(screen.getByText('added dinner', { exact: false })).toBeVisible();
    expect(screen.getByText('deleted settlement', { exact: false })).toBeVisible();
  });
});
