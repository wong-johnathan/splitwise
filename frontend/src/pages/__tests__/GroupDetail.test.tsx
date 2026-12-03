import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import GroupDetail from '../GroupDetail';
import { api, ApiError } from '@/api/client';
import { formatDate } from '@/lib/utils';
import { useGroupRealtime } from '@/hooks/use-realtime';

vi.mock('@/hooks/use-auth', () => ({
  useAuth: () => ({ user: { id: 1, name: 'Alice', email: 'alice@example.com' }, logout: vi.fn() }),
}));
vi.mock('@/hooks/use-realtime', () => ({ useGroupRealtime: vi.fn() }));
vi.mock('@/components/SpendingBreakdown', () => ({ default: () => null }));
vi.mock('@/components/layout/Navbar', () => ({ default: () => null }));

const group = {
  id: 1,
  name: 'Tokyo trip',
  description: 'Weekend getaway',
  base_currency: 'JPY',
  multi_currency: false,
  created_by: 2,
};
const members = [
  { id: 1, name: 'Alice', email: 'alice@example.com' },
  { id: 2, name: 'Bob', email: 'bob@example.com' },
];
const balances = [
  { userId: 1, name: 'Alice', balance: 1800 },
  { userId: 2, name: 'Bob', balance: -1800 },
];
const transactions = [
  {
    id: 7,
    type: 'expense',
    revision: 5,
    description: 'Dinner at Shibuya',
    amount: 4000,
    paid_by: 1,
    paid_by_name: 'Alice',
    split_method: 'equal',
    expense_date: '2026-06-10T12:00:00Z',
    created_at: '2026-06-10T12:00:00Z',
    category_name: 'Food',
    currency: 'JPY',
    splits: [{ id: 1, user_id: 2, amount: 2000, name: 'Bob', settled: false }],
  },
  {
    id: 7,
    type: 'payment',
    revision: 3,
    description: 'Bob paid Alice',
    amount: 200,
    paid_by: 2,
    paid_by_name: 'Bob',
    expense_date: '2026-06-09T12:00:00Z',
    created_at: '2026-06-11T12:00:00Z',
    note: 'Cash reimbursed',
    currency: 'JPY',
    splits: [],
  },
];

function renderGroupDetail(id = '1') {
  return render(
    <MemoryRouter initialEntries={[`/groups/${id}`]}>
      <Routes>
        <Route path="/groups/:id" element={<GroupDetail />} />
      </Routes>
    </MemoryRouter>
  );
}

describe('GroupDetail', () => {
  beforeEach(() => {
    localStorage.clear();
    vi.restoreAllMocks();
    vi.mocked(useGroupRealtime).mockReturnValue({ connectionStatus: 'connected', onlineMembers: [] });
    vi.spyOn(api, 'getGroup').mockResolvedValue({ group, members, balances, debts: [] });
    vi.spyOn(api, 'getExpenses').mockResolvedValue({ expenses: transactions });
    vi.spyOn(api, 'getActivityLogs').mockResolvedValue({ activityLogs: [] });
  });

  it('can search and filter history by transaction type without changing group balances', async () => {
    renderGroupDetail();
    expect(await screen.findByText('Dinner at Shibuya')).toBeInTheDocument();
    expect(screen.getByText('Bob paid Alice')).toBeInTheDocument();
    expect(screen.getByText('You are owed')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Settlements' }));
    expect(screen.queryByText('Dinner at Shibuya')).not.toBeInTheDocument();
    expect(screen.getByText('Bob paid Alice')).toBeInTheDocument();
    expect(screen.getByText('You are owed')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'All' }));
    fireEvent.change(screen.getByRole('searchbox', { name: 'Search transactions' }), {
      target: { value: 'FOOD' },
    });
    expect(screen.getByText('Dinner at Shibuya')).toBeInTheDocument();
    expect(screen.queryByText('Bob paid Alice')).not.toBeInTheDocument();

    fireEvent.change(screen.getByRole('searchbox', { name: 'Search transactions' }), {
      target: { value: 'no matching transaction' },
    });
    expect(screen.getByText('No matching transactions')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Clear filters' }));
    expect(screen.getByText('Dinner at Shibuya')).toBeInTheDocument();
    expect(screen.getByText('Bob paid Alice')).toBeInTheDocument();
  });

  it('uses the settlement date and actual currency for transaction and split amounts', async () => {
    renderGroupDetail();
    const expenseRow = (await screen.findByText('Dinner at Shibuya')).closest('article')!;
    expect(within(expenseRow).getByText('¥4,000')).toBeInTheDocument();
    expect(within(expenseRow).getByText('Bob: ¥2,000')).toBeInTheDocument();

    const paymentRow = screen.getByText('Bob paid Alice').closest('article')!;
    expect(within(paymentRow).getByText(formatDate(transactions[1].expense_date))).toBeInTheDocument();
    expect(within(paymentRow).queryByText(formatDate(transactions[1].created_at))).not.toBeInTheDocument();
    expect(within(paymentRow).getByText('¥200')).toBeInTheDocument();
  });

  it('shows a retryable network error rather than incorrectly claiming the group does not exist', async () => {
    vi.mocked(api.getGroup).mockRejectedValueOnce(new ApiError('Server unavailable', 500));
    renderGroupDetail();
    expect(await screen.findByText('Could not load group')).toBeInTheDocument();
    expect(screen.queryByText('Group not found')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByText('Dinner at Shibuya')).toBeInTheDocument();
    expect(api.getGroup).toHaveBeenCalledTimes(2);
  });

  it('does not disable an unrelated expense with the same ID as a pending settlement deletion', async () => {
    let finishDelete: (value: { message: string }) => void = () => {};
    vi.spyOn(api, 'deletePayment').mockImplementation(() => new Promise(resolve => { finishDelete = resolve; }));
    renderGroupDetail();
    const expenseRow = (await screen.findByText('Dinner at Shibuya')).closest('article')!;
    const paymentRow = screen.getByText('Bob paid Alice').closest('article')!;
    const deletePayment = within(paymentRow).getByRole('button', { name: 'Delete settlement' });
    fireEvent.click(deletePayment);
    const dialog = screen.getByRole('dialog', { name: 'Delete settlement?' });
    expect(vi.mocked(useGroupRealtime).mock.calls.slice(-1)[0]?.[3]).toEqual({ kind: 'deleting_payment', transactionId: 7 });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Delete settlement' }));
    expect(api.deletePayment).toHaveBeenCalledWith(7, 3);
    expect(deletePayment).toBeDisabled();
    expect(within(expenseRow).getByRole('button', { name: 'Delete expense' })).toBeEnabled();
    finishDelete({ message: 'Deleted' });
    await waitFor(() => expect(deletePayment).toBeEnabled());
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(vi.mocked(useGroupRealtime).mock.calls.slice(-1)[0]?.[3]).toEqual({ kind: 'viewing' });
  });

  it('shows collaborator activity only on the matching expense/payment row without fetching data for presence', async () => {
    vi.mocked(useGroupRealtime).mockReturnValue({
      connectionStatus: 'connected',
      onlineMembers: [
        { userId: 1, name: 'Alice', activities: [{ kind: 'editing_payment', transactionId: 7 }] },
        { userId: 2, name: 'Bob', activities: [{ kind: 'editing_expense', transactionId: 7 }] },
      ],
    });
    renderGroupDetail();
    const expenseRow = (await screen.findByText('Dinner at Shibuya')).closest('article')!;
    const paymentRow = screen.getByText('Bob paid Alice').closest('article')!;
    expect(within(expenseRow).getByText('Bob is editing this expense')).toBeInTheDocument();
    expect(within(paymentRow).queryByText(/editing this settlement/)).not.toBeInTheDocument();

    vi.mocked(useGroupRealtime).mockReturnValue({
      connectionStatus: 'connected',
      onlineMembers: [{ userId: 2, name: 'Bob', activities: [{ kind: 'deleting_payment', transactionId: 7 }] }],
    });
    fireEvent.change(screen.getByRole('searchbox', { name: 'Search transactions' }), { target: { value: ' ' } });
    expect(within(expenseRow).queryByText(/editing this expense/)).not.toBeInTheDocument();
    expect(within(paymentRow).getByText('Bob is deleting this settlement')).toBeInTheDocument();
    expect(api.getGroup).toHaveBeenCalledTimes(1);
    expect(api.getExpenses).toHaveBeenCalledTimes(1);
  });

  it('advertises a delete review, clears it on cancel, and never deletes until confirmed', async () => {
    const deleteExpense = vi.spyOn(api, 'deleteExpense').mockResolvedValue({ message: 'Deleted' });
    renderGroupDetail();
    const row = (await screen.findByText('Dinner at Shibuya')).closest('article')!;
    fireEvent.click(within(row).getByRole('button', { name: 'Delete expense' }));
    const dialog = screen.getByRole('dialog', { name: 'Delete expense?' });
    expect(deleteExpense).not.toHaveBeenCalled();
    expect(vi.mocked(useGroupRealtime).mock.calls.slice(-1)[0]?.[3]).toEqual({ kind: 'deleting_expense', transactionId: 7 });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(deleteExpense).not.toHaveBeenCalled();
    expect(vi.mocked(useGroupRealtime).mock.calls.slice(-1)[0]?.[3]).toEqual({ kind: 'viewing' });
  });

  it('refreshes after a conflicting delete without retrying or deleting the newer revision', async () => {
    const deleteExpense = vi.spyOn(api, 'deleteExpense').mockRejectedValue(new ApiError('Expense was modified', 409));
    renderGroupDetail();
    const row = (await screen.findByText('Dinner at Shibuya')).closest('article')!;
    fireEvent.click(within(row).getByRole('button', { name: 'Delete expense' }));
    fireEvent.click(within(screen.getByRole('dialog', { name: 'Delete expense?' })).getByRole('button', { name: 'Delete expense' }));
    await screen.findByText(/changed before it could be deleted/);
    expect(deleteExpense).toHaveBeenCalledTimes(1);
    expect(deleteExpense).toHaveBeenCalledWith(7, 5);
    await waitFor(() => expect(api.getExpenses).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  });

  it('does not allow confirmation after a live update changes the reviewed revision', async () => {
    const deleteExpense = vi.spyOn(api, 'deleteExpense').mockResolvedValue({ message: 'Deleted' });
    renderGroupDetail();
    const row = (await screen.findByText('Dinner at Shibuya')).closest('article')!;
    fireEvent.click(within(row).getByRole('button', { name: 'Delete expense' }));
    const dialog = screen.getByRole('dialog', { name: 'Delete expense?' });
    vi.mocked(api.getExpenses).mockResolvedValue({ expenses: [{ ...transactions[0], revision: 6 }, transactions[1]] });
    const onEvent = vi.mocked(useGroupRealtime).mock.calls.slice(-1)[0]?.[2];
    await act(async () => { onEvent?.({ type: 'expense_updated', data: { expenseId: 7 } }); });
    expect(await within(dialog).findByText(/changed while you were reviewing/)).toBeInTheDocument();
    expect(within(dialog).getByRole('button', { name: 'Delete expense' })).toBeDisabled();
    expect(deleteExpense).not.toHaveBeenCalled();
  });

  it('refuses to delete a row if it has no revision from the server', async () => {
    vi.mocked(api.getExpenses).mockResolvedValue({ expenses: [
      { ...transactions[0], revision: undefined }, transactions[1],
    ] });
    const deleteExpense = vi.spyOn(api, 'deleteExpense').mockResolvedValue({ message: 'Deleted' });
    renderGroupDetail();
    const row = (await screen.findByText('Dinner at Shibuya')).closest('article')!;
    fireEvent.click(within(row).getByRole('button', { name: 'Delete expense' }));
    expect(await screen.findByText(/latest revision is not available/)).toBeInTheDocument();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(deleteExpense).not.toHaveBeenCalled();
    await waitFor(() => expect(api.getExpenses).toHaveBeenCalledTimes(2));
  });

  it('does not offer group deletion to a non-creator', async () => {
    renderGroupDetail();
    await screen.findByText('Dinner at Shibuya');
    expect(screen.queryByRole('button', { name: 'Delete this group and all its data' })).not.toBeInTheDocument();
  });
});
