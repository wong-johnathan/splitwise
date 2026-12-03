import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { api } from '@/api/client';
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
  ApiError: class ApiError extends Error {},
}));

vi.mock('@/hooks/use-auth', () => ({ useAuth: () => ({ user: { id: 1, name: 'Alice' } }) }));
vi.mock('@/components/layout/Navbar', () => ({ default: () => <nav>SplitEasy</nav> }));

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
  id: 4, from_user: 2, from_name: 'Bob', to_user: 1, to_name: 'Alice',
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
  vi.mocked(api.getGroup).mockResolvedValue(group);
  vi.mocked(api.getPayments).mockResolvedValue({ payments: [payment] });
  vi.mocked(api.getCurrencies).mockResolvedValue({
    currencies: [{ code: 'EUR', rate: 1 }, { code: 'USD', rate: 2 }],
  });
  vi.mocked(api.createPayment).mockResolvedValue({ payment: {} });
  vi.mocked(api.updatePayment).mockResolvedValue({ payment: {} });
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

  it('preserves the original currency and rate and allows clearing a note', async () => {
    renderEdit();
    expect(await screen.findByLabelText('Amount (USD)')).toHaveValue(25);
    fireEvent.change(screen.getByLabelText('Amount (USD)'), { target: { value: '30' } });
    fireEvent.change(screen.getByLabelText('Note (optional)'), { target: { value: '' } });
    expect(screen.getByText('€24.00 EUR')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Save changes' }));
    await waitFor(() => expect(api.updatePayment).toHaveBeenCalledWith(4, expect.objectContaining({
      amount: 30, note: '', currency: 'USD', fxRate: 0.8,
    })));
    expect(await screen.findByText('Group page')).toBeInTheDocument();
  });
});
