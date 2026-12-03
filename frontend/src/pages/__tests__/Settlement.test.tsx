import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { api, ApiError } from '@/api/client';
import { formatDateTime } from '@/lib/utils';
import SettleUp from '../SettleUp';
import EditSettlement from '../EditSettlement';

vi.mock('@/api/client', () => ({
  api: {
    getGroup: vi.fn(),
    getPayments: vi.fn(),
    getCurrencies: vi.fn(),
    createPayment: vi.fn(),
    updatePayment: vi.fn(),
    deletePayment: vi.fn(),
  },
  ApiError: class ApiError extends Error {
    constructor(message: string, public status: number) { super(message); }
  },
}));

vi.mock('@/hooks/use-auth', () => ({ useAuth: () => ({ user: { id: 1, name: 'Alice' } }) }));
vi.mock('@/components/layout/Navbar', () => ({ default: () => <nav>SplitEasy</nav> }));

const realtimeMock = vi.hoisted(() => ({
  onEvent: undefined as ((event: any) => void) | undefined,
  activity: undefined as any,
  onlineMembers: [] as any[],
}));

vi.mock('@/hooks/use-realtime', () => ({
  useGroupRealtime: (_groupId: number, _token: string, onEvent: (event: any) => void, activity: any) => {
    realtimeMock.onEvent = onEvent;
    realtimeMock.activity = activity;
    return { connectionStatus: 'connected', onlineMembers: realtimeMock.onlineMembers };
  },
}));
vi.mock('@/components/GroupPresence', () => ({ default: () => <div>Group presence</div>, GroupPresence: () => <div>Group presence</div> }));

function receiveEvent(event: any) {
  act(() => realtimeMock.onEvent?.(event));
}

const group = {
  group: { id: 7, name: 'Holiday', base_currency: 'EUR', multi_currency: true },
  members: [],
  balances: [],
  debts: [
    { fromUser: 2, fromUserName: 'Bob', toUser: 1, toUserName: 'Alice', amount: 50 },
    { fromUser: 1, fromUserName: 'Alice', toUser: 3, toUserName: 'Charlie', amount: 20 },
  ],
};

const payment = {
  id: 4, revision: 2, from_user: 2, from_name: 'Bob', to_user: 1, to_name: 'Alice',
  amount: 25, currency: 'USD', fx_rate: '0.800000', note: 'Bank transfer',
  date: '2026-06-10T13:45:00.000Z', created_at: '2026-06-12T13:45:00.000Z',
};

function renderSettleUp() {
  return render(
    <MemoryRouter initialEntries={['/groups/7/settle-up']}>
      <Routes><Route path="/groups/:id/settle-up" element={<SettleUp />} /></Routes>
    </MemoryRouter>,
  );
}

function renderEdit() {
  return render(
    <MemoryRouter initialEntries={['/groups/7/payments/4/edit']}>
      <Routes>
        <Route path="/groups/:groupId/payments/:paymentId/edit" element={<EditSettlement />} />
        <Route path="/groups/:groupId" element={<p>Group page</p>} />
      </Routes>
    </MemoryRouter>,
  );
}

beforeEach(() => {
  vi.resetAllMocks();
  realtimeMock.onEvent = undefined;
  realtimeMock.activity = undefined;
  realtimeMock.onlineMembers = [];
  vi.mocked(api.getGroup).mockResolvedValue(group);
  vi.mocked(api.getPayments).mockResolvedValue({ payments: [payment] });
  vi.mocked(api.getCurrencies).mockResolvedValue({
    currencies: [{ code: 'EUR', rate: 1 }, { code: 'USD', rate: 2 }],
  });
  vi.mocked(api.createPayment).mockResolvedValue({ payment: {} });
  vi.mocked(api.updatePayment).mockResolvedValue({ payment: {} });
  vi.mocked(api.deletePayment).mockResolvedValue({ message: 'Deleted' });
});

afterEach(cleanup);

describe('SettleUp', () => {
  it('does not show a false settled state when loading fails, and retries', async () => {
    vi.mocked(api.getGroup).mockRejectedValueOnce(new Error('offline'));
    renderSettleUp();
    expect(await screen.findByRole('alert')).toHaveTextContent('Could not load settlements');
    expect(screen.queryByText('All settled up!')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByRole('button', { name: /Bob owes you.*EUR/ })).toBeInTheDocument();
  });

  it('records an incoming payment in the group currency with the actual local date converted to UTC', async () => {
    renderSettleUp();
    fireEvent.click(await screen.findByRole('button', { name: /Bob owes you.*EUR/ }));
    expect(screen.getByLabelText('Amount (EUR)')).toHaveValue(50);
    fireEvent.change(screen.getByLabelText('Settlement date & time'), { target: { value: '2026-06-09T14:30' } });
    fireEvent.change(screen.getByLabelText('Note (optional)'), { target: { value: '  paid back  ' } });
    fireEvent.click(screen.getByRole('button', { name: 'Record payment' }));
    await waitFor(() => expect(api.createPayment).toHaveBeenCalledWith({
      groupId: 7,
      fromUser: 2,
      toUser: 1,
      amount: 50,
      currency: 'EUR',
      fxRate: 1,
      date: new Date('2026-06-09T14:30').toISOString(),
      note: 'paid back',
    }));
    expect(await screen.findByRole('status')).toHaveTextContent('Payment recorded');
  });

  it('converts the default amount and previews a partial payment when changing currency', async () => {
    renderSettleUp();
    fireEvent.click(await screen.findByRole('button', { name: /You owe Charlie.*EUR/ }));
    fireEvent.change(screen.getByLabelText('Payment currency'), { target: { value: 'USD' } });
    await waitFor(() => expect(screen.getByLabelText('Amount (USD)')).toHaveValue(40));
    fireEvent.change(screen.getByLabelText('Amount (USD)'), { target: { value: '20' } });
    expect(screen.getByText('Remaining debt:')).toHaveTextContent('€10.00 EUR');
    fireEvent.click(screen.getByRole('button', { name: 'Record payment' }));
    await waitFor(() => expect(api.createPayment).toHaveBeenCalledWith(expect.objectContaining({
      fromUser: 1, toUser: 3, amount: 20, currency: 'USD', fxRate: 0.5,
    })));
  });

  it('blocks foreign-currency recording when rates are unavailable and allows a retry', async () => {
    vi.mocked(api.getCurrencies).mockRejectedValueOnce(new Error('offline'));
    renderSettleUp();
    fireEvent.click(await screen.findByRole('button', { name: /You owe Charlie.*EUR/ }));
    fireEvent.change(screen.getByLabelText('Payment currency'), { target: { value: 'USD' } });
    expect(await screen.findByText(/Exchange rate unavailable/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Record payment' })).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: 'Retry rate' }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Record payment' })).toBeEnabled());
  });

  it('warns about overpayment and handles a failed recording without losing the form', async () => {
    vi.mocked(api.createPayment).mockRejectedValueOnce(new Error('offline'));
    renderSettleUp();
    fireEvent.click(await screen.findByRole('button', { name: /You owe Charlie.*EUR/ }));
    fireEvent.change(screen.getByLabelText('Amount (EUR)'), { target: { value: '21.00' } });
    expect(screen.getByText(/This exceeds the outstanding balance/)).toHaveTextContent('€1.00 EUR');
    fireEvent.click(screen.getByRole('button', { name: 'Record payment' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Failed to record payment');
    expect(screen.getByLabelText('Amount (EUR)')).toHaveValue(21);
    expect(screen.getByRole('button', { name: 'Record payment' })).toBeEnabled();
  });

  it('does not enable recording an amount with more than two decimals or a blank date', async () => {
    renderSettleUp();
    fireEvent.click(await screen.findByRole('button', { name: /You owe Charlie.*EUR/ }));
    fireEvent.change(screen.getByLabelText('Amount (EUR)'), { target: { value: '1.005' } });
    expect(screen.getByRole('button', { name: 'Record payment' })).toBeDisabled();
    fireEvent.change(screen.getByLabelText('Amount (EUR)'), { target: { value: '1.05' } });
    expect(screen.getByRole('button', { name: 'Record payment' })).toBeEnabled();
    fireEvent.change(screen.getByLabelText('Settlement date & time'), { target: { value: '' } });
    expect(screen.getByRole('button', { name: 'Record payment' })).toBeDisabled();
  });

  it('refreshes live debt amounts without clearing a foreign currency draft and requires review', async () => {
    renderSettleUp();
    fireEvent.click(await screen.findByRole('button', { name: /You owe Charlie.*EUR/ }));
    expect(realtimeMock.activity).toEqual({ kind: 'recording_payment' });
    fireEvent.change(screen.getByLabelText('Payment currency'), { target: { value: 'USD' } });
    await waitFor(() => expect(screen.getByLabelText('Amount (USD)')).toHaveValue(40));
    fireEvent.change(screen.getByLabelText('Amount (USD)'), { target: { value: '8' } });
    fireEvent.change(screen.getByLabelText('Note (optional)'), { target: { value: 'Actual bank transfer' } });

    vi.mocked(api.getGroup).mockResolvedValue({
      ...group,
      debts: [group.debts[0], { ...group.debts[1], amount: 12 }],
    });
    receiveEvent({ type: 'payment_created', data: { paymentId: 7 } });
    expect(await screen.findByText(/suggested payment has changed/i)).toBeInTheDocument();
    expect(screen.getByLabelText('Amount (USD)')).toHaveValue(8);
    expect(screen.getByLabelText('Note (optional)')).toHaveValue('Actual bank transfer');
    expect(screen.getByRole('button', { name: 'Record payment' })).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: 'Review updated balance' }));
    expect(screen.getByLabelText('Amount (USD)')).toHaveValue(8);
    expect(screen.getByText('Remaining debt:')).toHaveTextContent('€8.00 EUR');
    expect(screen.getByRole('button', { name: 'Record payment' })).toBeEnabled();
  });

  it('keeps the draft and blocks recording when the suggested debt was paid elsewhere', async () => {
    renderSettleUp();
    fireEvent.click(await screen.findByRole('button', { name: /You owe Charlie.*EUR/ }));
    fireEvent.change(screen.getByLabelText('Note (optional)'), { target: { value: 'Draft note' } });
    vi.mocked(api.getGroup).mockResolvedValue({ ...group, debts: [group.debts[0]] });
    receiveEvent({ type: 'payment_created', data: { paymentId: 8 } });
    expect(await screen.findByText(/suggested payment is no longer outstanding/i)).toBeInTheDocument();
    expect(screen.getByLabelText('Note (optional)')).toHaveValue('Draft note');
    expect(screen.getByRole('button', { name: 'Record payment' })).toBeDisabled();
    expect(api.createPayment).not.toHaveBeenCalled();
  });

  it('checks the current debt before recording even if a live event was missed', async () => {
    renderSettleUp();
    fireEvent.click(await screen.findByRole('button', { name: /You owe Charlie.*EUR/ }));
    vi.mocked(api.getGroup).mockResolvedValue({ ...group, debts: [group.debts[0]] });
    fireEvent.click(screen.getByRole('button', { name: 'Record payment' }));
    expect(await screen.findByText(/suggested payment is no longer outstanding/i)).toBeInTheDocument();
    expect(api.createPayment).not.toHaveBeenCalled();
  });

  it('announces payment deletion while confirming and sends the loaded revision', async () => {
    renderSettleUp();
    fireEvent.click(await screen.findByRole('button', { name: 'Delete payment from Bob to Alice' }));
    expect(realtimeMock.activity).toEqual({ kind: 'deleting_payment', transactionId: 4 });
    const dialog = screen.getByRole('dialog');
    expect(api.deletePayment).not.toHaveBeenCalled();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Delete payment' }));
    await waitFor(() => expect(api.deletePayment).toHaveBeenCalledWith(4, 2));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  });

  it('prevents confirmation while another member has modified the selected payment', async () => {
    renderSettleUp();
    fireEvent.click(await screen.findByRole('button', { name: 'Delete payment from Bob to Alice' }));
    vi.mocked(api.getPayments).mockResolvedValue({ payments: [{ ...payment, revision: 3, amount: 30 }] });
    receiveEvent({ type: 'payment_updated', data: { paymentId: 4 } });
    const dialog = screen.getByRole('dialog');
    await waitFor(() => expect(dialog).toHaveTextContent(/payment has changed/i));
    expect(within(dialog).getByRole('button', { name: 'Delete payment' })).toBeDisabled();
    expect(api.deletePayment).not.toHaveBeenCalled();
  });

  it('does not allow deleting a payment with an unknown revision', async () => {
    vi.mocked(api.getPayments).mockResolvedValue({ payments: [{ ...payment, revision: 0 }] });
    renderSettleUp();
    expect(await screen.findByRole('button', { name: 'Delete payment from Bob to Alice' })).toBeDisabled();
    expect(screen.getByText('Payment version unavailable.')).toBeInTheDocument();
    expect(api.deletePayment).not.toHaveBeenCalled();
  });

  it('keeps a conflicted delete confirmation open and blocks retry until renewed', async () => {
    vi.mocked(api.deletePayment).mockRejectedValueOnce(new ApiError('Out of date', 409));
    renderSettleUp();
    fireEvent.click(await screen.findByRole('button', { name: 'Delete payment from Bob to Alice' }));
    const dialog = screen.getByRole('dialog');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Delete payment' }));
    await waitFor(() => expect(dialog).toHaveTextContent(/payment has changed/i));
    expect(within(dialog).getByRole('button', { name: 'Delete payment' })).toBeDisabled();
    expect(api.deletePayment).toHaveBeenCalledTimes(1);
  });

  it('shows payment dates and original currencies in history', async () => {
    renderSettleUp();
    expect(await screen.findByText(formatDateTime(payment.date))).toBeInTheDocument();
    expect(screen.queryByText(formatDateTime(payment.created_at))).not.toBeInTheDocument();
    expect(screen.getByText('$25.00 USD')).toBeInTheDocument();
  });
});

describe('EditSettlement', () => {
  it('does not render an editable form when a payment is missing', async () => {
    vi.mocked(api.getPayments).mockResolvedValueOnce({ payments: [] });
    renderEdit();
    expect(await screen.findByRole('alert')).toHaveTextContent('Payment not found');
    expect(screen.queryByRole('button', { name: 'Save changes' })).not.toBeInTheDocument();
  });

  it('announces editing the specific payment and warns when someone else is editing it', async () => {
    realtimeMock.onlineMembers = [{ userId: 2, name: 'Bob', activities: [{ kind: 'editing_payment', transactionId: 4 }] }];
    renderEdit();
    await screen.findByLabelText('Amount (USD)');
    expect(realtimeMock.activity).toEqual({ kind: 'editing_payment', transactionId: 4 });
    expect(screen.getByText(/Bob.*editing.*payment/i)).toBeInTheDocument();
  });

  it('blocks stale edits while preserving draft inputs until an explicit latest-version reload', async () => {
    renderEdit();
    fireEvent.change(await screen.findByLabelText('Amount (USD)'), { target: { value: '32' } });
    fireEvent.change(screen.getByLabelText('Note (optional)'), { target: { value: 'Unsaved draft' } });
    receiveEvent({ type: 'payment_updated', data: { paymentId: 99 } });
    expect(screen.getByRole('button', { name: 'Save changes' })).toBeEnabled();
    vi.mocked(api.getPayments).mockResolvedValue({ payments: [{ ...payment, revision: 3, amount: 27, note: 'Latest note' }] });
    receiveEvent({ type: 'payment_updated', data: { paymentId: 4 } });
    expect(screen.getByRole('alert')).toHaveTextContent(/payment has changed/i);
    expect(screen.getByLabelText('Amount (USD)')).toHaveValue(32);
    expect(screen.getByLabelText('Note (optional)')).toHaveValue('Unsaved draft');
    expect(screen.getByRole('button', { name: 'Save changes' })).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: 'Reload latest payment' }));
    await waitFor(() => expect(screen.getByLabelText('Amount (USD)')).toHaveValue(27));
    expect(screen.getByLabelText('Note (optional)')).toHaveValue('Latest note');
    expect(screen.getByRole('button', { name: 'Save changes' })).toBeEnabled();
  });

  it('preserves the draft on a server revision conflict', async () => {
    vi.mocked(api.updatePayment).mockRejectedValueOnce(new ApiError('Payment has changed', 409));
    renderEdit();
    fireEvent.change(await screen.findByLabelText('Amount (USD)'), { target: { value: '35' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save changes' }));
    expect(await screen.findByText(/payment has changed/i)).toBeInTheDocument();
    expect(screen.getByLabelText('Amount (USD)')).toHaveValue(35);
    expect(screen.getByRole('button', { name: 'Save changes' })).toBeDisabled();
  });

  it('checks the revision after reconnecting and preserves a draft for a deleted payment', async () => {
    renderEdit();
    fireEvent.change(await screen.findByLabelText('Note (optional)'), { target: { value: 'Draft to keep' } });
    vi.mocked(api.getPayments).mockResolvedValue({ payments: [] });
    receiveEvent({ type: 'reconnected', data: {} });
    expect(await screen.findByText(/payment was deleted/i)).toBeInTheDocument();
    expect(screen.getByLabelText('Note (optional)')).toHaveValue('Draft to keep');
    expect(screen.getByRole('button', { name: 'Save changes' })).toBeDisabled();
  });

  it('does not allow saving when the payment version is unavailable', async () => {
    vi.mocked(api.getPayments).mockResolvedValue({ payments: [{ ...payment, revision: undefined }] });
    renderEdit();
    expect(await screen.findByRole('alert')).toHaveTextContent('Could not verify the payment version');
    expect(screen.getByRole('button', { name: 'Save changes' })).toBeDisabled();
    expect(api.updatePayment).not.toHaveBeenCalled();
    vi.mocked(api.getPayments).mockResolvedValue({ payments: [payment] });
    fireEvent.click(screen.getByRole('button', { name: 'Reload latest payment' }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Save changes' })).toBeEnabled());
  });

  it('preserves the original currency and rate and allows clearing a note', async () => {
    renderEdit();
    expect(await screen.findByLabelText('Amount (USD)')).toHaveValue(25);
    fireEvent.change(screen.getByLabelText('Amount (USD)'), { target: { value: '30' } });
    fireEvent.change(screen.getByLabelText('Note (optional)'), { target: { value: '' } });
    expect(screen.getByText('€24.00 EUR')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Save changes' }));
    await waitFor(() => expect(api.updatePayment).toHaveBeenCalledWith(4, expect.objectContaining({
      amount: 30, note: '', currency: 'USD', fxRate: 0.8, expectedRevision: 2,
    })));
    expect(await screen.findByText('Group page')).toBeInTheDocument();
  });
});
