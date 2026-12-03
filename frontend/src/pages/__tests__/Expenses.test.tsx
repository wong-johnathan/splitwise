import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { api, ApiError } from '@/api/client';
import { useGroupRealtime, type GroupRealtimeEvent } from '@/hooks/use-realtime';
import { receiptApi } from '@/api/receipts';
import NewExpense from '../NewExpense';
import EditExpense from '../EditExpense';

vi.mock('@/api/client', () => ({
  api: {
    getGroup: vi.fn(),
    getCategories: vi.fn(),
    getCurrencies: vi.fn(),
    getExpense: vi.fn(),
    createExpense: vi.fn(),
    updateExpense: vi.fn(),
  },
  ApiError: class ApiError extends Error { constructor(message: string, public status: number) { super(message); } },
}));

vi.mock('@/api/receipts', async (importOriginal) => {
  const original = await importOriginal<typeof import('@/api/receipts')>();
  return { ...original, receiptApi: { list: vi.fn(), upload: vi.fn(), download: vi.fn(), remove: vi.fn() } };
});

vi.mock('@/hooks/use-realtime', () => ({ useGroupRealtime: vi.fn() }));

vi.mock('@/hooks/use-auth', () => ({ useAuth: () => ({ user: { id: 2, name: 'Ben' } }) }));
vi.mock('@/components/layout/Navbar', () => ({ default: () => null }));

const members = [{ id: 1, name: 'Alice' }, { id: 2, name: 'Ben' }, { id: 3, name: 'Cara' }];
function group(multiCurrency = false) {
  return { group: { name: 'Trip', base_currency: 'EUR', multi_currency: multiCurrency }, members, balances: [], debts: [] };
}

function savedExpense(description = 'Hotel', revision = 1) {
  return { expense: { group_id: 1, revision, description, amount: 12, paid_by: 2, split_method: 'equal', currency: 'EUR' },
    splits: [{ user_id: 1, amount: 6 }, { user_id: 2, amount: 6 }] };
}

function emitRealtime(event: GroupRealtimeEvent) {
  const callback = vi.mocked(useGroupRealtime).mock.calls.slice(-1)[0][2];
  act(() => callback?.(event));
}

function renderExpense(edit = false) {
  return render(
    <MemoryRouter initialEntries={[edit ? '/groups/1/expenses/8/edit' : '/groups/1/expenses/new']}>
      <Routes>
        <Route path="/groups/:id/expenses/new" element={<NewExpense />} />
        <Route path="/groups/:groupId/expenses/:expenseId/edit" element={<EditExpense />} />
        <Route path="/groups/:id" element={<p>Group details</p>} />
      </Routes>
    </MemoryRouter>,
  );
}

async function fillBasics(amount = '10') {
  fireEvent.change(await screen.findByLabelText(/description/i), { target: { value: 'Dinner' } });
  fireEvent.change(screen.getByLabelText(/amount \(EUR\)/i), { target: { value: amount } });
}

describe('Expense forms', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    localStorage.setItem('token', 'test-token');
    vi.mocked(useGroupRealtime).mockReturnValue({ connectionStatus: 'connected', onlineMembers: [] });
    vi.mocked(api.getGroup).mockResolvedValue(group());
    vi.mocked(api.getCategories).mockResolvedValue({ categories: [] });
    vi.mocked(api.getCurrencies).mockResolvedValue({ currencies: [{ code: 'EUR', rate: 1 }, { code: 'USD', rate: 0.8 }] });
    vi.mocked(api.createExpense).mockResolvedValue({ expense: { id: 8 }, splits: [] });
    vi.mocked(receiptApi.list).mockResolvedValue({ receipts: [] });
    vi.mocked(api.updateExpense).mockResolvedValue({ expense: {}, splits: [] });
  });
  afterEach(() => { cleanup(); localStorage.clear(); });

  it('defaults to the signed-in payer and preserves selected participants when payer changes', async () => {
    renderExpense();
    await fillBasics();
    const payer = screen.getByLabelText(/paid by/i);
    expect(payer).toHaveValue('2');
    fireEvent.click(screen.getByRole('checkbox', { name: /cara/i }));
    fireEvent.change(payer, { target: { value: '1' } });
    expect(screen.getByRole('checkbox', { name: /cara/i })).not.toBeChecked();
    fireEvent.click(screen.getByRole('button', { name: 'Add Expense' }));
    await waitFor(() => expect(api.createExpense).toHaveBeenCalledWith(expect.objectContaining({
      paidBy: 1, memberIds: [1, 2], currency: 'EUR', fxRate: 1,
    })));
  });

  it('only totals selected participants, shows the unallocated amount, and disables invalid custom splits', async () => {
    renderExpense();
    await fillBasics();
    fireEvent.click(screen.getByRole('button', { name: 'Exact amounts' }));
    fireEvent.change(screen.getByLabelText('Alice amount'), { target: { value: '4' } });
    fireEvent.change(screen.getByLabelText('Ben amount'), { target: { value: '4' } });
    fireEvent.change(screen.getByLabelText('Cara amount'), { target: { value: '2' } });
    expect(screen.getByRole('button', { name: 'Add Expense' })).toBeEnabled();
    fireEvent.click(screen.getByRole('checkbox', { name: /cara/i }));
    expect(screen.getByText(/€2.00 remaining/i)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Add Expense' })).toBeDisabled();
    fireEvent.change(screen.getByLabelText('Ben amount'), { target: { value: '6' } });
    expect(screen.getByText(/fully allocated/i)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Add Expense' }));
    await waitFor(() => expect(api.createExpense).toHaveBeenCalledWith(expect.objectContaining({
      splits: [{ userId: 1, amount: 4 }, { userId: 2, amount: 6 }],
    })));
  });

  it('allocates exact cents in a percentage split and sends the displayed amounts', async () => {
    renderExpense();
    await fillBasics('10.01');
    fireEvent.click(screen.getByRole('button', { name: 'Percentages' }));
    fireEvent.change(screen.getByLabelText('Alice percentage'), { target: { value: '33.33' } });
    fireEvent.change(screen.getByLabelText('Ben percentage'), { target: { value: '33.33' } });
    fireEvent.change(screen.getByLabelText('Cara percentage'), { target: { value: '33.34' } });
    expect(screen.getByText(/fully allocated/i)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Add Expense' }));
    await waitFor(() => expect(api.createExpense).toHaveBeenCalledTimes(1));
    const splits = vi.mocked(api.createExpense).mock.calls[0][0].splits!;
    expect(splits.reduce((n, split) => n + Math.round(split.amount * 100), 0)).toBe(1001);
    expect(splits.map((s) => s.percentage)).toEqual([33.33, 33.33, 33.34]);
  });

  it('shows a recoverable edit load error instead of spinning forever', async () => {
    vi.mocked(api.getExpense).mockRejectedValueOnce(new Error('offline')).mockResolvedValue({
      expense: { group_id: 1, revision: 1, description: 'Hotel', amount: 12, paid_by: 1, split_method: 'equal', currency: 'EUR' },
      splits: [{ user_id: 1, amount: 12 }],
    });
    renderExpense(true);
    expect(await screen.findByRole('alert')).toHaveTextContent(/couldn.t load/i);
    fireEvent.click(screen.getByRole('button', { name: /try again/i }));
    expect(await screen.findByLabelText(/description/i)).toHaveValue('Hotel');
  });

  it('retains the original exchange rate when editing an existing foreign-currency expense', async () => {
    vi.mocked(api.getGroup).mockResolvedValue(group(true));
    vi.mocked(api.getExpense).mockResolvedValue({
      expense: { group_id: 1, revision: 1, description: 'Hotel', amount: 20, paid_by: 2, split_method: 'custom', currency: 'USD', fx_rate: 1.2 },
      splits: [{ user_id: 1, amount: 20 }],
    });
    renderExpense(true);
    fireEvent.change(await screen.findByLabelText(/description/i), { target: { value: 'Hotel room' } });
    expect(screen.getByLabelText('Alice amount')).toHaveValue(20);
    fireEvent.click(screen.getByRole('button', { name: 'Save Changes' }));
    await waitFor(() => expect(api.updateExpense).toHaveBeenCalledWith(8, expect.objectContaining({
      description: 'Hotel room', currency: 'USD', fxRate: 1.2,
    })));
  });

  it('does not save a foreign currency before a matching rate is loaded', async () => {
    vi.mocked(api.getGroup).mockResolvedValue(group(true));
    renderExpense();
    await fillBasics();
    fireEvent.change(screen.getByLabelText('Currency'), { target: { value: 'TWD' } });
    expect(await screen.findByText(/exchange rate unavailable/i)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Add Expense' })).toBeDisabled();
  });

  it('preserves original split order and leftover cent when editing', async () => {
    vi.mocked(api.getExpense).mockResolvedValue({
      expense: { group_id: 1, revision: 1, description: 'Dinner', amount: 10, paid_by: 2, split_method: 'equal', currency: 'EUR' },
      splits: [{ user_id: 3, amount: 3.34 }, { user_id: 1, amount: 3.33 }, { user_id: 2, amount: 3.33 }],
    });
    renderExpense(true);
    const preview = await screen.findByRole('region', { name: 'Split preview' });
    expect(within(preview).getByText('Cara').parentElement).toHaveTextContent('€3.34');
    fireEvent.click(screen.getByRole('button', { name: 'Save Changes' }));
    await waitFor(() => expect(api.updateExpense).toHaveBeenCalledWith(8, expect.objectContaining({ memberIds: [3, 1, 2] })));
  });

  it('does not save whitespace descriptions or cleared date values', async () => {
    renderExpense();
    await fillBasics();
    fireEvent.change(screen.getByLabelText(/description/i), { target: { value: '  ' } });
    expect(screen.getByRole('button', { name: 'Add Expense' })).toBeDisabled();
    fireEvent.change(screen.getByLabelText(/description/i), { target: { value: 'Dinner' } });
    fireEvent.change(screen.getByLabelText(/date & time/i), { target: { value: '' } });
    expect(screen.getByRole('button', { name: 'Add Expense' })).toBeDisabled();
    expect(api.createExpense).not.toHaveBeenCalled();
  });

  it('requires multiple actual payer contributions to total the expense', async () => {
    renderExpense();
    await fillBasics('10.01');
    fireEvent.click(screen.getByRole('button', { name: 'Multiple people' }));
    fireEvent.change(screen.getByLabelText('Alice paid amount'), { target: { value: '4' } });
    fireEvent.change(screen.getByLabelText('Ben paid amount'), { target: { value: '6' } });
    const contribution = screen.getByRole('region', { name: 'Payment contributions' });
    expect(within(contribution).getByText(/€0.01 remaining/i)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Add Expense' })).toBeDisabled();
    fireEvent.change(screen.getByLabelText('Ben paid amount'), { target: { value: '6.01' } });
    expect(within(contribution).getByText(/payment fully accounted for/i)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Add Expense' }));
    await waitFor(() => expect(api.createExpense).toHaveBeenCalledWith(expect.objectContaining({
      payers: [{ userId: 2, amount: 6.01 }, { userId: 1, amount: 4 }],
      memberIds: [1, 2, 3],
    })));
  });

  it('loads and preserves multiple payer contributions when editing', async () => {
    vi.mocked(api.getExpense).mockResolvedValue({
      expense: { group_id: 1, revision: 1, description: 'Hotel', amount: 12, paid_by: 3, split_method: 'equal', currency: 'EUR', payers: [
        { user_id: 3, name: 'Cara', amount: 5 }, { user_id: 1, name: 'Alice', amount: 7 },
      ] },
      splits: [{ user_id: 1, amount: 6 }, { user_id: 2, amount: 6 }],
    });
    renderExpense(true);
    fireEvent.change(await screen.findByLabelText(/description/i), { target: { value: 'Hotel room' } });
    expect(screen.getByRole('button', { name: 'Multiple people' })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByLabelText('Cara paid amount')).toHaveValue(5);
    expect(screen.getByLabelText('Alice paid amount')).toHaveValue(7);
    // Switching modes accidentally must not erase the multiple-payer draft.
    fireEvent.click(screen.getByRole('button', { name: 'One person' }));
    fireEvent.click(screen.getByRole('button', { name: 'Multiple people' }));
    expect(screen.getByLabelText('Alice paid amount')).toHaveValue(7);
    fireEvent.click(screen.getByRole('button', { name: 'Save Changes' }));
    await waitFor(() => expect(api.updateExpense).toHaveBeenCalledWith(8, expect.objectContaining({
      description: 'Hotel room', payers: [{ userId: 3, amount: 5 }, { userId: 1, amount: 7 }],
    })));
  });

  it('attaches staged receipts after creating the expense and never resubmits expenses if upload fails', async () => {
    vi.mocked(receiptApi.upload).mockRejectedValueOnce(new Error('Network error'));
    vi.mocked(api.getExpense).mockResolvedValue({
      expense: { group_id: 1, revision: 1, description: 'Dinner', amount: 10, paid_by: 2, split_method: 'equal', currency: 'EUR' },
      splits: [{ user_id: 1, amount: 10 }],
    });
    renderExpense();
    await fillBasics();
    const file = new File(['receipt'], 'Dinner.pdf', { type: 'application/pdf' });
    fireEvent.change(screen.getByLabelText(/add receipts/i), { target: { files: [file] } });
    expect(screen.getByText('Dinner.pdf')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Add Expense' }));
    expect(await screen.findByText(/expense saved.*receipt/i)).toBeInTheDocument();
    expect(api.createExpense).toHaveBeenCalledTimes(1);
    expect(receiptApi.upload).toHaveBeenCalledWith(8, file);
    expect(await screen.findByRole('heading', { name: 'Edit Expense' })).toBeInTheDocument();
  });

  it('does not silently discard selected receipts when saving changes', async () => {
    vi.mocked(api.getExpense).mockResolvedValue({
      expense: { group_id: 1, revision: 1, description: 'Dinner', amount: 10, paid_by: 2, split_method: 'equal', currency: 'EUR' },
      splits: [{ user_id: 1, amount: 10 }],
    });
    renderExpense(true);
    const picker = await screen.findByLabelText(/add receipts/i);
    const file = new File(['receipt'], 'Dinner.pdf', { type: 'application/pdf' });
    fireEvent.change(picker, { target: { files: [file] } });
    expect(screen.getByRole('button', { name: 'Save Changes' })).toBeDisabled();
    expect(screen.getByText(/upload or remove the selected receipts/i)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Remove Dinner.pdf' }));
    expect(screen.getByRole('button', { name: 'Save Changes' })).toBeEnabled();
  });

  it('advertises adding activity without exposing draft values', async () => {
    renderExpense();
    await fillBasics();
    expect(useGroupRealtime).toHaveBeenLastCalledWith(1, 'test-token', expect.any(Function), { kind: 'adding_expense' });
  });

  it('warns about another member editing the same expense', async () => {
    vi.mocked(useGroupRealtime).mockReturnValue({ connectionStatus: 'connected', onlineMembers: [
      { userId: 2, name: 'Ben', activities: [{ kind: 'editing_expense', transactionId: 8 }] },
      { userId: 1, name: 'Alice', activities: [{ kind: 'editing_expense', transactionId: 8 }] },
      { userId: 3, name: 'Cara', activities: [{ kind: 'editing_expense', transactionId: 99 }] },
    ] });
    vi.mocked(api.getExpense).mockResolvedValue(savedExpense());
    renderExpense(true);
    expect(await screen.findByText('Alice is also editing this expense.')).toBeInTheDocument();
    expect(useGroupRealtime).toHaveBeenLastCalledWith(1, 'test-token', expect.any(Function), { kind: 'editing_expense', transactionId: 8 });
  });

  it('preserves a stale draft and requires explicit confirmation before loading latest revision', async () => {
    vi.mocked(api.getExpense).mockResolvedValueOnce(savedExpense('Hotel', 3)).mockResolvedValue(savedExpense('Latest hotel', 4));
    renderExpense(true);
    const description = await screen.findByLabelText(/description/i);
    fireEvent.change(description, { target: { value: 'My draft' } });
    emitRealtime({ type: 'expense_updated', data: { expenseId: 99 } });
    expect(screen.getByRole('button', { name: 'Save Changes' })).toBeEnabled();
    emitRealtime({ type: 'expense_updated', data: { expenseId: 8 } });
    expect(screen.getByRole('alert')).toHaveTextContent(/changed since you opened/i);
    expect(description).toHaveValue('My draft');
    expect(screen.getByRole('button', { name: 'Save Changes' })).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: 'Reload latest' }));
    expect(screen.getByRole('dialog')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Keep draft' }));
    expect(api.getExpense).toHaveBeenCalledTimes(1);
    expect(description).toHaveValue('My draft');
    fireEvent.click(screen.getByRole('button', { name: 'Reload latest' }));
    fireEvent.click(screen.getByRole('button', { name: 'Discard and reload' }));
    await waitFor(() => expect(screen.getByLabelText(/description/i)).toHaveValue('Latest hotel'));
    expect(screen.getByRole('button', { name: 'Save Changes' })).toBeEnabled();
    fireEvent.click(screen.getByRole('button', { name: 'Save Changes' }));
    await waitFor(() => expect(api.updateExpense).toHaveBeenCalledWith(8, expect.objectContaining({ expectedRevision: 4 })));
  });

  it('keeps the stale draft visible if an explicitly requested reload fails', async () => {
    vi.mocked(api.getExpense).mockResolvedValueOnce(savedExpense('Hotel', 3)).mockRejectedValue(new Error('Offline'));
    renderExpense(true);
    const description = await screen.findByLabelText(/description/i);
    fireEvent.change(description, { target: { value: 'Draft still here' } });
    emitRealtime({ type: 'expense_updated', data: { expenseId: 8 } });
    fireEvent.click(screen.getByRole('button', { name: 'Reload latest' }));
    fireEvent.click(screen.getByRole('button', { name: 'Discard and reload' }));
    expect(await screen.findByText(/could not load the latest expense/i)).toBeInTheDocument();
    expect(screen.getByLabelText(/description/i)).toHaveValue('Draft still here');
    expect(screen.getByRole('button', { name: 'Save Changes' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Reload latest' })).toBeEnabled();
  });

  it('blocks a save if the server does not provide a valid edit revision', async () => {
    vi.mocked(api.getExpense).mockResolvedValue(savedExpense('Hotel', 0));
    renderExpense(true);
    expect(await screen.findByRole('alert')).toHaveTextContent(/couldn.t load this expense/i);
    expect(screen.queryByRole('button', { name: 'Save Changes' })).not.toBeInTheDocument();
  });

  it('blocks saving a deleted expense without clearing the draft', async () => {
    vi.mocked(api.getExpense).mockResolvedValue(savedExpense());
    renderExpense(true);
    const description = await screen.findByLabelText(/description/i);
    fireEvent.change(description, { target: { value: 'Unsaved update' } });
    emitRealtime({ type: 'expense_deleted', data: { expenseId: 8 } });
    expect(screen.getByRole('alert')).toHaveTextContent(/expense was removed/i);
    expect(description).toHaveValue('Unsaved update');
    expect(screen.getByRole('button', { name: 'Save Changes' })).toBeDisabled();
    expect(screen.queryByRole('button', { name: 'Reload latest' })).not.toBeInTheDocument();
  });

  it('handles server revision conflicts without overwriting the current form', async () => {
    vi.mocked(api.getExpense).mockResolvedValue(savedExpense('Hotel', 5));
    vi.mocked(api.updateExpense).mockRejectedValueOnce(new ApiError('Conflict', 409));
    renderExpense(true);
    const description = await screen.findByLabelText(/description/i);
    fireEvent.change(description, { target: { value: 'My changes' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save Changes' }));
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent(/changed since you opened/i));
    expect(description).toHaveValue('My changes');
    expect(api.updateExpense).toHaveBeenCalledWith(8, expect.objectContaining({ expectedRevision: 5 }));
    expect(screen.getByRole('button', { name: 'Save Changes' })).toBeDisabled();
    expect(api.updateExpense).toHaveBeenCalledTimes(1);
  });

  it('rechecks revision after reconnect without replacing the open draft', async () => {
    vi.mocked(api.getExpense).mockResolvedValueOnce(savedExpense('Hotel', 1)).mockResolvedValue(savedExpense('Other changes', 2));
    renderExpense(true);
    const description = await screen.findByLabelText(/description/i);
    fireEvent.change(description, { target: { value: 'Draft retained' } });
    emitRealtime({ type: 'reconnected', data: {} });
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent(/changed since you opened/i));
    expect(description).toHaveValue('Draft retained');
    expect(screen.getByRole('button', { name: 'Save Changes' })).toBeDisabled();
  });

  it('shows the actual equal amounts including the extra cent', async () => {
    renderExpense();
    await fillBasics();
    const summary = screen.getByRole('region', { name: 'Split preview' });
    expect(within(summary).getByText('€3.34')).toBeInTheDocument();
    expect(within(summary).getAllByText('€3.33')).toHaveLength(2);
  });
});
