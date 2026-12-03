export const RECURRENCE_FREQUENCIES = ['weekly', 'monthly', 'yearly'] as const;
export type RecurrenceFrequency = typeof RECURRENCE_FREQUENCIES[number];

export class RecurrenceValidationError extends Error {}

export function parseFrequency(value: unknown): RecurrenceFrequency {
  if (value !== 'weekly' && value !== 'monthly' && value !== 'yearly') {
    throw new RecurrenceValidationError('Choose a weekly, monthly, or yearly schedule');
  }
  return value;
}

/** Treat schedules as UTC calendar dates, not elapsed millisecond intervals. */
export function parseScheduleDate(value: unknown): string {
  if (typeof value !== 'string' || !/^[1-9]\d{3}-\d{2}-\d{2}$/.test(value)) {
    throw new RecurrenceValidationError('Choose a valid date');
  }
  const date = new Date(value + 'T00:00:00Z');
  if (!Number.isFinite(date.getTime()) || date.toISOString().slice(0, 10) !== value) {
    throw new RecurrenceValidationError('Choose a valid date');
  }
  return value;
}

export function todayUtc(now = new Date()): string {
  return now.toISOString().slice(0, 10);
}

/**
 * Monthly dates that do not exist (e.g. the 31st in February) clamp to that
 * month's last day, then return to the original day in longer months.
 * A leap-day yearly schedule behaves similarly.
 */
export function nextOccurrence(current: string, frequency: RecurrenceFrequency, anchorDay: number, anchorMonth: number): string {
  const date = new Date(parseScheduleDate(current) + 'T00:00:00Z');
  if (frequency === 'weekly') {
    date.setUTCDate(date.getUTCDate() + 7);
  } else {
    const year = date.getUTCFullYear() + (frequency === 'yearly' ? 1 : 0);
    const month = frequency === 'yearly' ? anchorMonth - 1 : date.getUTCMonth() + 1;
    const lastDay = new Date(Date.UTC(year, month + 1, 0)).getUTCDate();
    date.setTime(Date.UTC(year, month, Math.min(anchorDay, lastDay)));
  }
  return parseScheduleDate(date.toISOString().slice(0, 10));
}
