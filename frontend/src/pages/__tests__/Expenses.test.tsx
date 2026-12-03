import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { api } from '@/api/client';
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
  ApiError: class ApiError extends Error {},
}));

vi.mock('@/api/receipts', async (importOriginal) => {
  const original = await importOriginal<typeof import('@/api/receipts')>();
  return { ...original, receiptApi: { list: vi.fn(), upload: vi.fn(), download: vi.fn(), remove: vi.fn() } };
});

vi.mock('@/hooks/use-auth', () => ({ useAuth: () => ({ user: { id: 2, name: 'Ben' } }) }));
vi.mock('@/components/layout/Navbar', () => ({ default: () => null }));

const members = [{ id: 1, name: 'Alice' }, { id: 2, name: 'Ben' }, { id: 3, name: 'Cara' }];
function group(multiCurrency = false) {
  return { group: { name: 'Trip', base_currency: 'EUR', multi_currency: multiCurrency }, members, balances: [], debts: [] };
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
    vi.mocked(api.getGroup).mockResolvedValue(group());
    vi.mocked(api.getCategories).mockResolvedValue({ categories: [] });
    vi.mocked(api.getCurrencies).mockResolvedValue({ currencies: [{ code: 'EUR', rate: 1 }, { code: 'USD', rate: 0.8 }] });
    vi.mocked(api.createExpense).mockResolvedValue({ expense: { id: 8 }, splits: [] });
    vi.mocked(receiptApi.list).mockResolvedValue({ receipts: [] });
    vi.mocked(api.updateExpense).mockResolvedValue({ expense: {}, splits: [] });
  });
  afterEach(cleanup);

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

  it('initializes exact shares, adjusts the remaining participant and retains fixed amounts', async () => {
    renderExpense();
    await fillBasics();
    fireEvent.click(screen.getByRole('button', { name: 'Exact amounts' }));
    expect(screen.getByLabelText('Alice amount')).toHaveValue(3.34);
    expect(screen.getByLabelText('Ben amount')).toHaveValue(3.33);
    expect(screen.getByLabelText('Cara amount')).toHaveValue(3.33);
    expect(screen.getByLabelText('Cara amount')).toHaveAttribute('readonly');
    expect(screen.getByLabelText('Remaining share')).toHaveValue('3');
    fireEvent.change(screen.getByLabelText('Alice amount'), { target: { value: '4' } });
    fireEvent.change(screen.getByLabelText('Ben amount'), { target: { value: '4' } });
    expect(screen.getByLabelText('Cara amount')).toHaveValue(2);
    expect(screen.getByRole('button', { name: 'Add Expense' })).toBeEnabled();
    fireEvent.click(screen.getByRole('checkbox', { name: /cara/i }));
    expect(screen.getByLabelText('Remaining share')).toHaveValue('2');
    expect(screen.getByLabelText('Ben amount')).toHaveValue(6);
    expect(screen.getByLabelText('Ben amount')).toHaveAttribute('readonly');
    fireEvent.click(screen.getByRole('button', { name: 'Add Expense' }));
    await waitFor(() => expect(api.createExpense).toHaveBeenCalledWith(expect.objectContaining({
      memberIds: [1, 2], splits: [{ userId: 1, amount: 4 }, { userId: 2, amount: 6 }],
    })));
  });

  it('blocks overallocated exact splits and automatically adjusts to edited totals', async () => {
    vi.mocked(api.getExpense).mockResolvedValue({
      expense: { group_id: 1, description: 'Dinner', amount: 10, paid_by: 2, split_method: 'custom', currency: 'EUR' },
      splits: [{ user_id: 1, amount: 4 }, { user_id: 2, amount: 6 }],
    });
    renderExpense(true);
    const amount = await screen.findByLabelText(/amount \(EUR\)/i);
    expect(screen.getByLabelText('Alice amount')).toHaveValue(4);
    expect(screen.getByLabelText('Ben amount')).toHaveValue(6);
    fireEvent.change(amount, { target: { value: '12.01' } });
    expect(screen.getByLabelText('Alice amount')).toHaveValue(4);
    expect(screen.getByLabelText('Ben amount')).toHaveValue(8.01);
    expect(screen.getByRole('button', { name: 'Save Changes' })).toBeEnabled();
    fireEvent.change(amount, { target: { value: '3' } });
    expect(screen.getByLabelText('Ben amount')).toHaveValue(null);
    expect(screen.getByText(/€1.00 over the expense/i)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Save Changes' })).toBeDisabled();
    fireEvent.change(screen.getByLabelText('Alice amount'), { target: { value: '2' } });
    expect(screen.getByLabelText('Ben amount')).toHaveValue(1);
    fireEvent.click(screen.getByRole('button', { name: 'Save Changes' }));
    await waitFor(() => expect(api.updateExpense).toHaveBeenCalledWith(8, expect.objectContaining({
      amount: 3, splits: [{ userId: 1, amount: 2 }, { userId: 2, amount: 1 }],
    })));
  });

  it('allocates exact cents in percentages with an automatic remaining percentage', async () => {
    renderExpense();
    await fillBasics('10.01');
    fireEvent.click(screen.getByRole('button', { name: 'Percentages' }));
    expect(screen.getByLabelText('Alice percentage')).toHaveValue(33.34);
    fireEvent.change(screen.getByLabelText('Alice percentage'), { target: { value: '33.33' } });
    fireEvent.change(screen.getByLabelText('Ben percentage'), { target: { value: '33.33' } });
    expect(screen.getByLabelText('Cara percentage')).toHaveValue(33.34);
    expect(screen.getByLabelText('Cara percentage')).toHaveAttribute('readonly');
    fireEvent.change(screen.getByLabelText('Alice percentage'), { target: { value: '80' } });
    expect(screen.getByText(/13.33% over 100%/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Add Expense' })).toBeDisabled();
    fireEvent.change(screen.getByLabelText('Alice percentage'), { target: { value: '33.33' } });
    expect(screen.getByText(/fully allocated/i)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Add Expense' }));
    await waitFor(() => expect(api.createExpense).toHaveBeenCalledTimes(1));
    const splits = vi.mocked(api.createExpense).mock.calls[0][0].splits!;
    expect(splits.reduce((n, split) => n + Math.round(split.amount * 100), 0)).toBe(1001);
    expect(splits.map((s) => s.percentage)).toEqual([33.33, 33.33, 33.34]);
  });

  it('changes remaining-member designation without changing already allocated shares', async () => {
    renderExpense();
    await fillBasics();
    fireEvent.click(screen.getByRole('button', { name: 'Exact amounts' }));
    fireEvent.change(screen.getByLabelText('Alice amount'), { target: { value: '4' } });
    fireEvent.change(screen.getByLabelText('Ben amount'), { target: { value: '2' } });
    expect(screen.getByLabelText('Cara amount')).toHaveValue(4);
    fireEvent.change(screen.getByLabelText('Remaining share'), { target: { value: '1' } });
    expect(screen.getByLabelText('Alice amount')).toHaveValue(4);
    expect(screen.getByLabelText('Alice amount')).toHaveAttribute('readonly');
    expect(screen.getByLabelText('Cara amount')).not.toHaveAttribute('readonly');
    fireEvent.change(screen.getByLabelText('Cara amount'), { target: { value: '5' } });
    expect(screen.getByLabelText('Alice amount')).toHaveValue(3);
    fireEvent.click(screen.getByRole('checkbox', { name: /cara/i }));
    fireEvent.click(screen.getByRole('checkbox', { name: /cara/i }));
    expect(screen.getByLabelText('Cara amount')).toHaveValue(0);
    expect(screen.getByLabelText('Alice amount')).toHaveValue(8);
  });

  it('seeds exact allocations when a total is first provided after selecting the method', async () => {
    renderExpense();
    fireEvent.change(await screen.findByLabelText(/description/i), { target: { value: 'Dinner' } });
    fireEvent.click(screen.getByRole('button', { name: 'Exact amounts' }));
    fireEvent.change(screen.getByLabelText(/amount \(EUR\)/i), { target: { value: '10' } });
    expect(screen.getByLabelText('Alice amount')).toHaveValue(3.34);
    expect(screen.getByLabelText('Ben amount')).toHaveValue(3.33);
    expect(screen.getByLabelText('Cara amount')).toHaveValue(3.33);
  });

  it('preserves valid unequal shares across mode changes and gives a single member the full allocation', async () => {
    vi.mocked(api.getExpense).mockResolvedValue({
      expense: { group_id: 1, description: 'Dinner', amount: 10, paid_by: 2, split_method: 'custom', currency: 'EUR' },
      splits: [{ user_id: 1, amount: 2 }, { user_id: 2, amount: 8 }],
    });
    renderExpense(true);
    await screen.findByLabelText('Alice amount');
    fireEvent.click(screen.getByRole('button', { name: 'Percentages' }));
    expect(screen.getByLabelText('Alice percentage')).toHaveValue(20);
    expect(screen.getByLabelText('Ben percentage')).toHaveValue(80);
    fireEvent.click(screen.getByRole('checkbox', { name: /ben/i }));
    expect(screen.getByLabelText('Alice percentage')).toHaveValue(100);
    fireEvent.click(screen.getByRole('button', { name: 'Exact amounts' }));
    expect(screen.getByLabelText('Alice amount')).toHaveValue(10);
    expect(screen.getByRole('button', { name: 'Save Changes' })).toBeEnabled();
  });

  it('explicitly reviews a legacy invalid stored total before allowing a corrected save', async () => {
    vi.mocked(api.getExpense).mockResolvedValue({
      expense: { group_id: 1, description: 'Legacy hotel', amount: 10, paid_by: 1, split_method: 'custom', currency: 'EUR' },
      splits: [{ user_id: 1, amount: 6 }, { user_id: 2, amount: 3.99 }],
    });
    renderExpense(true);
    expect(await screen.findByText('Saved split needs review')).toBeInTheDocument();
    expect(screen.getByText(/€9.99.*€10.00/)).toBeInTheDocument();
    expect(screen.getByLabelText('Alice amount')).toHaveValue(6);
    expect(screen.getByLabelText('Ben amount')).toHaveValue(4);
    expect(screen.getByRole('button', { name: 'Save Changes' })).toBeDisabled();
    expect(api.updateExpense).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Confirm reviewed split' }));
    expect(screen.getByRole('button', { name: 'Save Changes' })).toBeEnabled();
    fireEvent.click(screen.getByRole('button', { name: 'Save Changes' }));
    await waitFor(() => expect(api.updateExpense).toHaveBeenCalledWith(8, expect.objectContaining({
      splits: [{ userId: 1, amount: 6 }, { userId: 2, amount: 4 }],
    })));
  });

  it('shows a recoverable edit load error instead of spinning forever', async () => {
    vi.mocked(api.getExpense).mockRejectedValueOnce(new Error('offline')).mockResolvedValue({
      expense: { group_id: 1, description: 'Hotel', amount: 12, paid_by: 1, split_method: 'equal', currency: 'EUR' },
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
      expense: { group_id: 1, description: 'Hotel', amount: 20, paid_by: 2, split_method: 'custom', currency: 'USD', fx_rate: 1.2 },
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
      expense: { group_id: 1, description: 'Dinner', amount: 10, paid_by: 2, split_method: 'equal', currency: 'EUR' },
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
      expense: { group_id: 1, description: 'Hotel', amount: 12, paid_by: 3, split_method: 'equal', currency: 'EUR', payers: [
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
      expense: { group_id: 1, description: 'Dinner', amount: 10, paid_by: 2, split_method: 'equal', currency: 'EUR' },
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
      expense: { group_id: 1, description: 'Dinner', amount: 10, paid_by: 2, split_method: 'equal', currency: 'EUR' },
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

  it('shows the actual equal amounts including the extra cent', async () => {
    renderExpense();
    await fillBasics();
    const summary = screen.getByRole('region', { name: 'Split preview' });
    expect(within(summary).getByText('€3.34')).toBeInTheDocument();
    expect(within(summary).getAllByText('€3.33')).toHaveLength(2);
  });
});
