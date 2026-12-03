import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { api } from '@/api/client';
import Dashboard from '../Dashboard';

vi.mock('@/api/client', () => ({ api: { getGroups: vi.fn() } }));
vi.mock('@/hooks/use-auth', () => ({
  useAuth: () => ({ user: { id: 1, name: 'Alex Tan' }, logout: vi.fn() }),
}));

const groups = [
  { id: 1, name: 'Bali trip', description: 'Holiday', member_count: '3', base_currency: 'SGD', balance: 85.25 },
  { id: 2, name: 'Flatmates', member_count: '2', base_currency: 'SGD', balance: -30 },
  { id: 3, name: 'New York', member_count: '4', base_currency: 'USD', balance: -100 },
  { id: 4, name: 'Dinner crew', member_count: '1', base_currency: 'USD', balance: 0 },
];

function renderDashboard() {
  return render(
    <MemoryRouter future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
      <Dashboard />
    </MemoryRouter>
  );
}

describe('Dashboard', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    vi.mocked(api.getGroups).mockResolvedValue({ groups });
  });

  afterEach(cleanup);

  it('keeps separate balance totals for each base currency and identifies direction', async () => {
    renderDashboard();
    const sgd = await screen.findByRole('region', { name: 'SGD balances' });
    expect(within(sgd).getByText('S$85.25')).toBeInTheDocument();
    expect(within(sgd).getByText('S$30.00')).toBeInTheDocument();
    expect(within(sgd).getByText('S$55.25')).toBeInTheDocument();
    const usd = screen.getByRole('region', { name: 'USD balances' });
    expect(within(usd).getAllByText('$100.00')).toHaveLength(2);
    expect(screen.getByRole('link', { name: 'SplitEasy' })).toHaveAttribute('href', '/dashboard');
    expect(screen.getByRole('link', { name: /Bali trip/ })).toHaveAttribute('href', '/groups/1');
    expect(within(screen.getByRole('link', { name: /Flatmates/ })).getByText('You owe')).toBeInTheDocument();
    expect(within(screen.getByRole('link', { name: /Dinner crew/ })).getByText('Settled up')).toBeInTheDocument();
  });

  it('searches groups by name or description and filters by balance status', async () => {
    renderDashboard();
    await screen.findByRole('link', { name: /Bali trip/ });
    const search = screen.getByRole('searchbox', { name: 'Search groups' });
    fireEvent.change(search, { target: { value: 'holiday' } });
    expect(screen.getByRole('link', { name: /Bali trip/ })).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: /Flatmates/ })).not.toBeInTheDocument();

    fireEvent.change(search, { target: { value: '' } });
    fireEvent.click(screen.getByRole('button', { name: 'You owe' }));
    expect(screen.getByRole('link', { name: /Flatmates/ })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /New York/ })).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: /Dinner crew/ })).not.toBeInTheDocument();

    fireEvent.change(search, { target: { value: 'bali' } });
    expect(screen.getByText('No matching groups')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Clear filters' }));
    expect(screen.getByRole('link', { name: /Dinner crew/ })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: "You're owed" }));
    expect(screen.getByRole('link', { name: /Bali trip/ })).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: /Flatmates/ })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Settled' }));
    expect(screen.getByRole('link', { name: /Dinner crew/ })).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: /New York/ })).not.toBeInTheDocument();
  });

  it('shows a retriable error instead of claiming there are no groups', async () => {
    vi.mocked(api.getGroups).mockRejectedValueOnce(new Error('Network error'));
    renderDashboard();
    expect(await screen.findByRole('alert')).toHaveTextContent('Could not load your groups');
    expect(screen.queryByText('No groups yet')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByRole('link', { name: /Bali trip/ })).toBeInTheDocument();
  });

  it('keeps the first-group action available in an empty dashboard', async () => {
    vi.mocked(api.getGroups).mockResolvedValueOnce({ groups: [] });
    renderDashboard();
    expect(await screen.findByText('No groups yet')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Create Your First Group' })).toBeInTheDocument();
    expect(screen.queryByRole('searchbox')).not.toBeInTheDocument();
  });
});
