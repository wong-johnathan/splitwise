import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { api } from '@/api/client';
import { recurringApi, RecurringSchedule } from '@/api/recurring';
import RecurringExpenses from '../RecurringExpenses';

vi.mock('@/components/layout/Navbar', () => ({ default: () => null }));
vi.mock('@/hooks/use-realtime', () => ({ useGroupRealtime: vi.fn() }));

const group = { id: 5, name: 'Household', base_currency: 'SGD' };
const members = [{id: 1, name: 'Alice'}, {id: 2, name: 'Bob'}];
const expense = {
  id: 7, description: 'Utilities', amount: 40, currency: 'USD', amount_in_base: 54.8, fx_rate: 1.37,
  paid_by: 1, paid_by_name: 'Alice', splits: [{ user_id: 1, amount: 20 }, { user_id: 2, amount: 20 }],
};
const schedule: RecurringSchedule = {
  id: 8, group_id: 5, source_expense_id: 7, description: 'Utilities', amount: 40, amount_in_base: 54.8,
  currency: 'USD', base_currency: 'SGD', fx_rate: 1.37, frequency: 'monthly',
  next_date: '2035-01-31', active: true, last_generated_date: null, last_error: null,
  payers: [{ userId: 1, amount: 40 }], splits: [{ userId: 1, amount: 20 }, { userId: 2, amount: 20 }],
};

function mount() {
  return render(<MemoryRouter initialEntries={['/groups/5/recurring']}><Routes>
    <Route path="/groups/:groupId/recurring" element={<RecurringExpenses />} />
  </Routes></MemoryRouter>);
}

describe('RecurringExpenses', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    vi.spyOn(api, 'getGroup').mockResolvedValue({ group, members, balances: [], debts: [] });
    vi.spyOn(api, 'getExpenses').mockResolvedValue({ expenses: [expense, { ...expense, id: 9, description: 'Bob paid Alice', type: 'payment' }] });
    vi.spyOn(recurringApi, 'getSchedules').mockResolvedValue({ schedules: [] });
  });

  it('uses an expense snapshot, never a settlement, and explicitly explains a foreign template rate', async () => {
    vi.spyOn(recurringApi, 'createSchedule').mockResolvedValue({ schedule });
    mount();
    await screen.findByRole('heading', { name: 'Create a schedule' });
    expect(screen.queryByRole('option', { name: /Bob paid Alice/ })).not.toBeInTheDocument();
    fireEvent.change(screen.getByRole('combobox', { name: 'Template expense' }), { target: { value: '7' } });
    expect(screen.getByText(/fixed recorded rate/i)).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('First expense date'), { target: { value: '2035-01-31' } });
    fireEvent.click(screen.getByRole('button', { name: 'Create schedule' }));
    await waitFor(() => expect(recurringApi.createSchedule).toHaveBeenCalledWith({
      groupId: 5, expenseId: 7, frequency: 'monthly', nextDate: '2035-01-31',
    }));
    expect(await screen.findByText('Active', { exact: true })).toBeInTheDocument();
  });

  it('pauses and resumes a schedule with a chosen future date', async () => {
    vi.mocked(recurringApi.getSchedules).mockResolvedValue({ schedules: [schedule] });
    const update = vi.spyOn(recurringApi, 'updateSchedule')
      .mockResolvedValueOnce({ schedule: { ...schedule, active: false } })
      .mockResolvedValueOnce({ schedule: { ...schedule, next_date: '2035-02-15' } });
    mount();
    fireEvent.click(await screen.findByRole('button', { name: 'Pause schedule' }));
    await screen.findByText('Paused', { exact: true });
    expect(update).toHaveBeenNthCalledWith(1, 8, { active: false });
    fireEvent.change(screen.getByLabelText('Resume date'), { target: { value: '2035-02-15' } });
    fireEvent.click(screen.getByRole('button', { name: 'Resume schedule' }));
    await waitFor(() => expect(update).toHaveBeenNthCalledWith(2, 8, { active: true, nextDate: '2035-02-15' }));
    expect(await screen.findByText('Active', { exact: true })).toBeInTheDocument();
  });

  it('deletes only the schedule after confirmation', async () => {
    vi.mocked(recurringApi.getSchedules).mockResolvedValue({ schedules: [schedule] });
    vi.spyOn(window, 'confirm').mockReturnValue(true);
    vi.spyOn(recurringApi, 'deleteSchedule').mockResolvedValue({ message: 'Schedule deleted' });
    mount();
    fireEvent.click(await screen.findByRole('button', { name: 'Delete schedule' }));
    await waitFor(() => expect(recurringApi.deleteSchedule).toHaveBeenCalledWith(8));
    expect(window.confirm).toHaveBeenCalledWith(expect.stringContaining('Existing expenses'));
    expect(await screen.findByText('No recurring expenses yet')).toBeInTheDocument();
  });

  it('explains why archived groups cannot create or resume schedules', async () => {
    vi.mocked(api.getGroup).mockResolvedValue({ group: { ...group, archived_at: '2026-12-03' }, members, balances: [], debts: [] });
    vi.mocked(recurringApi.getSchedules).mockResolvedValue({ schedules: [{ ...schedule, active: false }] });
    mount();
    await screen.findByText(/Archived groups do not generate/);
    expect(screen.queryByRole('button', { name: 'Create schedule' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Resume schedule' })).not.toBeInTheDocument();
  });
});
