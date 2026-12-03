import { request } from './client';

export type RecurrenceFrequency = 'weekly' | 'monthly' | 'yearly';

interface SnapshotShare {
  userId: number;
  amount: number;
  percentage?: number | null;
}

export interface RecurringSchedule {
  id: number;
  group_id: number;
  source_expense_id: number | null;
  description: string;
  amount: number;
  amount_in_base: number;
  currency: string;
  base_currency: string;
  fx_rate: number;
  frequency: RecurrenceFrequency;
  next_date: string;
  active: boolean;
  last_generated_date: string | null;
  last_error: string | null;
  payers: SnapshotShare[];
  splits: SnapshotShare[];
}

export const recurringApi = {
  getSchedules: (groupId: number) =>
    request<{ schedules: RecurringSchedule[] }>(`/api/recurring?groupId=${groupId}`),
  createSchedule: (data: {
    groupId: number; expenseId: number; frequency: RecurrenceFrequency; nextDate: string;
  }) => request<{ schedule: RecurringSchedule }>('/api/recurring', { method: 'POST', body: JSON.stringify(data) }),
  updateSchedule: (id: number, data: { active?: boolean; nextDate?: string }) =>
    request<{ schedule: RecurringSchedule }>(`/api/recurring/${id}`, { method: 'PATCH', body: JSON.stringify(data) }),
  deleteSchedule: (id: number) => request<{ message: string }>(`/api/recurring/${id}`, { method: 'DELETE' }),
};
