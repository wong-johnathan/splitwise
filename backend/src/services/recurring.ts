import type { PoolClient } from 'pg';
import { pool, query } from '../db/pool';
import { moneyCents, positiveMoneyCents, TransactionValidationError } from './transaction-amounts';
import { broadcastToGroup } from './websocket';
import {
  nextOccurrence, parseFrequency, parseScheduleDate, RecurrenceFrequency, RecurrenceValidationError, todayUtc,
} from './recurring-dates';

export class RecurringRequestError extends Error {
  constructor(public status: number, message: string) { super(message); }
}

interface SnapshotShare {
  userId: number;
  amount: number;
  percentage?: number | null;
}

interface TemplateSnapshot {
  amount: string | number;
  amount_in_base: string | number;
  fx_rate: string | number;
  currency: string;
  base_currency: string;
  paid_by: number;
  splits: SnapshotShare[];
  payers: SnapshotShare[];
}

interface Schedule extends TemplateSnapshot {
  id: number;
  group_id: number;
  source_expense_id: number | null;
  created_by: number;
  description: string;
  category_id: number | null;
  split_method: string;
  frequency: RecurrenceFrequency;
  next_date: string;
  anchor_day: number;
  anchor_month: number;
  active: boolean;
  last_generated_date: string | null;
  last_error: string | null;
}

interface LockedSchedule extends Schedule {
  current_base_currency: string;
  current_multi_currency: boolean;
  archived_at: Date | null;
}

const dateColumns = 'r.next_date::text AS next_date, r.last_generated_date::text AS last_generated_date';
const returnedDates = 'next_date::text AS next_date, last_generated_date::text AS last_generated_date';
const MAX_OCCURRENCES_PER_RUN = 50;
const SCHEDULER_INTERVAL_MS = 60_000;

const toPublicSchedule = (schedule: Schedule) => ({
  ...schedule,
  amount: Number(schedule.amount),
  amount_in_base: Number(schedule.amount_in_base),
  fx_rate: Number(schedule.fx_rate),
});

const anchors = (date: string) => ({
  day: Number(date.slice(8, 10)),
  month: Number(date.slice(5, 7)),
});

function validateFutureDate(value: unknown): string {
  const date = parseScheduleDate(value);
  if (date < todayUtc()) throw new RecurrenceValidationError('Choose a date today or later');
  return date;
}

async function withTransaction<T>(fn: (client: PoolClient) => Promise<T>): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const result = await fn(client);
    await client.query('COMMIT');
    return result;
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}

async function groupMemberIds(client: PoolClient, groupId: number): Promise<number[]> {
  const result = await client.query('SELECT user_id FROM group_members WHERE group_id = $1', [groupId]);
  return result.rows.map(row => row.user_id);
}

/** Copy exact cents and participants, never infer a new split or convert at today's rate. */
function assertSnapshotValid(snapshot: TemplateSnapshot, memberIds: number[], currentBase: string, multiCurrency: boolean) {
  if (snapshot.base_currency !== currentBase) {
    throw new RecurrenceValidationError('The group base currency changed. Create a new schedule from a current expense.');
  }
  if (snapshot.currency !== currentBase && !multiCurrency) {
    throw new RecurrenceValidationError('Enable multi-currency in the group before repeating this expense.');
  }
  const members = new Set(memberIds);
  try {
    const amount = positiveMoneyCents(snapshot.amount);
    moneyCents(snapshot.amount_in_base);
    if (!Number.isFinite(Number(snapshot.fx_rate)) || Number(snapshot.fx_rate) <= 0) {
      throw new RecurrenceValidationError('The template exchange rate is unavailable.');
    }
    for (const shares of [snapshot.splits, snapshot.payers]) {
      if (!Array.isArray(shares) || shares.length === 0 || new Set(shares.map(s => s.userId)).size !== shares.length) {
        throw new RecurrenceValidationError('The template needs valid, unique payer and split shares.');
      }
      if (shares.some(share => !members.has(share.userId))) {
        throw new RecurrenceValidationError('A template participant is no longer in the group.');
      }
      const total = shares.reduce((sum, share) => sum + moneyCents(share.amount), 0);
      if (total !== amount) {
        throw new RecurrenceValidationError('The template payer and split amounts must each add up to the expense.');
      }
    }
    if (!snapshot.payers.some(payer => payer.userId === snapshot.paid_by) ||
        snapshot.payers.some(payer => positiveMoneyCents(payer.amount) <= 0)) {
      throw new RecurrenceValidationError('The template requires valid payer shares.');
    }
  } catch (error) {
    if (error instanceof TransactionValidationError) throw new RecurrenceValidationError(error.message);
    throw error;
  }
}

function publish(groupId: number, type: string, data: object) {
  try {
    broadcastToGroup(groupId, { type, data });
  } catch (error) {
    // Notifications are best effort; financial records were already committed.
    console.error('Recurring expense realtime update failed:', error);
  }
}

export async function listRecurringSchedules(groupId: number, actorId: number) {
  const membership = await query(
    'SELECT 1 FROM group_members WHERE group_id = $1 AND user_id = $2', [groupId, actorId],
  );
  if (!membership.rowCount) throw new RecurringRequestError(404, 'Group not found');
  const result = await query(
    `SELECT r.*, ${dateColumns} FROM recurring_expenses r
     WHERE r.group_id = $1 ORDER BY r.active DESC, r.next_date, r.id`, [groupId],
  );
  return result.rows.map(toPublicSchedule);
}

export async function createRecurringSchedule(input: {
  groupId: number; expenseId: number; actorId: number; frequency: unknown; nextDate: unknown;
}) {
  const frequency = parseFrequency(input.frequency);
  const nextDate = validateFutureDate(input.nextDate);
  const { day, month } = anchors(nextDate);

  const result = await withTransaction(async (client) => {
    const groupResult = await client.query(
      `SELECT g.* FROM groups g
       JOIN group_members gm ON gm.group_id = g.id AND gm.user_id = $2
       WHERE g.id = $1 FOR UPDATE OF g`, [input.groupId, input.actorId],
    );
    const group = groupResult.rows[0];
    if (!group) throw new RecurringRequestError(404, 'Group not found');
    if (group.archived_at) throw new RecurringRequestError(400, 'Restore the group before creating a schedule.');

    // Expense edits lock the expense row before updating its child shares.
    const expenseResult = await client.query(
      'SELECT * FROM expenses WHERE id = $1 AND group_id = $2 FOR SHARE',
      [input.expenseId, input.groupId],
    );
    const expense = expenseResult.rows[0];
    if (!expense) throw new RecurringRequestError(404, 'Expense not found in this group');

    const splitsResult = await client.query(
      'SELECT user_id, amount, percentage FROM expense_splits WHERE expense_id = $1 ORDER BY id',
      [input.expenseId],
    );
    const payersResult = await client.query(
      `SELECT COALESCE(ep.user_id, e.paid_by) AS user_id, COALESCE(ep.amount, e.amount) AS amount
       FROM expenses e LEFT JOIN expense_payers ep ON ep.expense_id = e.id
       WHERE e.id = $1 ORDER BY ep.id`, [input.expenseId],
    );
    const snapshot: TemplateSnapshot = {
      amount: expense.amount,
      amount_in_base: expense.amount_in_base,
      fx_rate: expense.fx_rate,
      currency: expense.currency || group.base_currency,
      base_currency: group.base_currency,
      paid_by: expense.paid_by,
      splits: splitsResult.rows.map(row => ({
        userId: row.user_id,
        amount: Number(row.amount),
        percentage: row.percentage == null ? null : Number(row.percentage),
      })),
      payers: payersResult.rows.map(row => ({ userId: row.user_id, amount: Number(row.amount) })),
    };
    assertSnapshotValid(snapshot, await groupMemberIds(client, input.groupId), group.base_currency, group.multi_currency);
    const category = expense.category_id == null ? null : (await client.query(
      'SELECT id FROM categories WHERE id = $1 AND group_id = $2 FOR SHARE',
      [expense.category_id, input.groupId],
    )).rows[0]?.id ?? null;

    const inserted = await client.query(
      `INSERT INTO recurring_expenses (
         group_id, source_expense_id, created_by, description, amount, currency, base_currency,
         amount_in_base, fx_rate, paid_by, category_id, split_method, splits, payers,
         frequency, next_date, anchor_day, anchor_month
       ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18)
       RETURNING *, ${returnedDates}`,
      [
        input.groupId, input.expenseId, input.actorId, expense.description,
        snapshot.amount, snapshot.currency, snapshot.base_currency, snapshot.amount_in_base,
        snapshot.fx_rate, snapshot.paid_by, category, expense.split_method || 'equal',
        JSON.stringify(snapshot.splits), JSON.stringify(snapshot.payers), frequency, nextDate, day, month,
      ],
    );
    return toPublicSchedule(inserted.rows[0]);
  });
  publish(result.group_id, 'recurring_updated', { scheduleId: result.id });
  return result;
}

async function lockSchedule(client: PoolClient, id: number, actorId: number): Promise<LockedSchedule> {
  // Group archival locks the group before pausing schedules; use the same
  // lock order here to avoid competing updates deadlocking.
  const groupResult = await client.query(
    `SELECT g.id, g.base_currency, g.multi_currency, g.archived_at
     FROM recurring_expenses r
     JOIN groups g ON g.id = r.group_id
     JOIN group_members gm ON gm.group_id = g.id AND gm.user_id = $2
     WHERE r.id = $1 FOR UPDATE OF g`, [id, actorId],
  );
  const group = groupResult.rows[0];
  if (!group) throw new RecurringRequestError(404, 'Schedule not found');
  const result = await client.query(
    `SELECT r.*, ${dateColumns} FROM recurring_expenses r WHERE id = $1 AND group_id = $2 FOR UPDATE`,
    [id, group.id],
  );
  if (!result.rows[0]) throw new RecurringRequestError(404, 'Schedule not found');
  return {
    ...result.rows[0],
    current_base_currency: group.base_currency,
    current_multi_currency: group.multi_currency,
    archived_at: group.archived_at,
  };
}

export async function updateRecurringSchedule(id: number, actorId: number, updates: { active?: unknown; nextDate?: unknown }) {
  if (updates.active !== undefined && typeof updates.active !== 'boolean') {
    throw new RecurrenceValidationError('Schedule status must be active or paused');
  }
  if (updates.active === undefined && updates.nextDate === undefined) {
    throw new RecurrenceValidationError('Choose a new date or status');
  }
  const requestedDate = updates.nextDate === undefined ? undefined : validateFutureDate(updates.nextDate);
  const result = await withTransaction(async (client) => {
    const schedule = await lockSchedule(client, id, actorId);
    if (schedule.archived_at) throw new RecurringRequestError(400, 'Restore this group before changing a schedule.');
    const active = typeof updates.active === 'boolean' ? updates.active : schedule.active;
    const nextDate = requestedDate || schedule.next_date;
    if (active && !schedule.active && nextDate < todayUtc()) {
      throw new RecurrenceValidationError('Choose a new date today or later before resuming this schedule.');
    }

    if (active) {
      assertSnapshotValid(
        schedule, await groupMemberIds(client, schedule.group_id),
        schedule.current_base_currency, schedule.current_multi_currency,
      );
    }

    const anchor = requestedDate && requestedDate !== schedule.next_date
      ? anchors(nextDate) : { day: schedule.anchor_day, month: schedule.anchor_month };
    // Don't resume at or before the last occurrence: that date may already
    // have an expense in the ledger, even if the expense has been deleted.
    if (requestedDate && schedule.last_generated_date && nextDate <= schedule.last_generated_date) {
      throw new RecurrenceValidationError('Choose a date after the last generated expense.');
    }

    const updated = await client.query(
      `UPDATE recurring_expenses
       SET active = $2, next_date = $3, anchor_day = $4, anchor_month = $5,
           last_error = NULL, updated_at = NOW()
       WHERE id = $1 RETURNING *, ${returnedDates}`,
      [id, active, nextDate, anchor.day, anchor.month],
    );
    return toPublicSchedule(updated.rows[0]);
  });
  publish(result.group_id, 'recurring_updated', { scheduleId: id });
  return result;
}

export async function deleteRecurringSchedule(id: number, actorId: number) {
  const groupId = await withTransaction(async (client) => {
    const schedule = await lockSchedule(client, id, actorId);
    if (schedule.archived_at) throw new RecurringRequestError(400, 'Restore this group before deleting a schedule.');
    // Cascades only occurrence markers, not the underlying generated expenses.
    await client.query('DELETE FROM recurring_expenses WHERE id = $1', [id]);
    return schedule.group_id;
  });
  publish(groupId, 'recurring_updated', { scheduleId: id });
}

type WorkerResult =
  | { kind: 'none' }
  | { kind: 'advanced'; groupId: number; scheduleId: number; expenseId?: number }
  | { kind: 'paused'; groupId: number; scheduleId: number };

/**
 * Process a single occurrence under the schedule/group row locks. The marker,
 * expense, payer/split children, log, and cursor update commit atomically.
 */
async function generateNextDue(asOf: string, skipIds: number[], selected: (id: number) => void, groupId?: number): Promise<WorkerResult> {
  return withTransaction(async (client) => {
    const due = await client.query(
      `SELECT r.*, ${dateColumns}, g.base_currency AS current_base_currency,
              g.multi_currency AS current_multi_currency, g.archived_at
       FROM recurring_expenses r JOIN groups g ON g.id = r.group_id
       WHERE r.active AND g.archived_at IS NULL AND r.next_date <= $1::date
         AND r.id <> ALL($2::int[]) AND ($3::int IS NULL OR r.group_id = $3)
       ORDER BY r.next_date, r.id LIMIT 1 FOR UPDATE OF r, g SKIP LOCKED`,
      [asOf, skipIds, groupId ?? null],
    );
    const schedule: LockedSchedule | undefined = due.rows[0];
    if (!schedule) return { kind: 'none' };
    selected(schedule.id);

    let nextDate: string;
    try {
      assertSnapshotValid(
        schedule,
        await groupMemberIds(client, schedule.group_id),
        schedule.current_base_currency,
        schedule.current_multi_currency,
      );
      nextDate = nextOccurrence(schedule.next_date, schedule.frequency, schedule.anchor_day, schedule.anchor_month);
    } catch (error) {
      if (!(error instanceof RecurrenceValidationError)) throw error;
      await client.query(
        'UPDATE recurring_expenses SET active = FALSE, last_error = $2, updated_at = NOW() WHERE id = $1',
        [schedule.id, error.message],
      );
      return { kind: 'paused', groupId: schedule.group_id, scheduleId: schedule.id };
    }

    const marker = await client.query(
      `INSERT INTO recurring_expense_occurrences (schedule_id, scheduled_date)
       VALUES ($1, $2) ON CONFLICT (schedule_id, scheduled_date) DO NOTHING RETURNING schedule_id`,
      [schedule.id, schedule.next_date],
    );
    let expenseId: number | undefined;
    if (marker.rowCount) {
      const created = await client.query(
        `INSERT INTO expenses (
           group_id, paid_by, description, amount, split_method, expense_date, category_id,
           currency, amount_in_base, fx_rate
         ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING id`,
        [
          schedule.group_id, schedule.paid_by, schedule.description, schedule.amount, schedule.split_method,
          schedule.next_date + 'T00:00:00Z', schedule.category_id, schedule.currency, schedule.amount_in_base, schedule.fx_rate,
        ],
      );
      expenseId = created.rows[0].id;
      for (const split of schedule.splits) {
        await client.query(
          'INSERT INTO expense_splits (expense_id, user_id, amount, percentage) VALUES ($1,$2,$3,$4)',
          [expenseId, split.userId, split.amount, split.percentage ?? null],
        );
      }
      for (const payer of schedule.payers) {
        await client.query(
          'INSERT INTO expense_payers (expense_id, user_id, amount) VALUES ($1,$2,$3)',
          [expenseId, payer.userId, payer.amount],
        );
      }
      await client.query(
        'UPDATE recurring_expense_occurrences SET expense_id = $3 WHERE schedule_id = $1 AND scheduled_date = $2',
        [schedule.id, schedule.next_date, expenseId],
      );
      await client.query(
        `INSERT INTO activity_logs (group_id, actor_id, action_type, entity_type, entity_id, description, metadata)
         VALUES ($1,$2,'created','expense',$3,$4,$5)`,
        [
          schedule.group_id, schedule.created_by, expenseId,
          `automatically recorded recurring expense "${schedule.description}" for ${schedule.next_date}`,
          JSON.stringify({ recurringScheduleId: schedule.id, scheduledDate: schedule.next_date }),
        ],
      );
    }
    await client.query(
      `UPDATE recurring_expenses
       SET next_date = $2, last_generated_date = GREATEST(last_generated_date, $3::date),
           last_error = NULL, updated_at = NOW() WHERE id = $1`,
      [schedule.id, nextDate, schedule.next_date],
    );
    return { kind: 'advanced', groupId: schedule.group_id, scheduleId: schedule.id, expenseId };
  });
}

/** Catch up bounded batches: several workers may safely run concurrently. */
export async function runRecurringExpenses(asOf = todayUtc(), groupId?: number): Promise<number> {
  parseScheduleDate(asOf);
  let generated = 0;
  const failedSchedules: number[] = [];
  for (let i = 0; i < MAX_OCCURRENCES_PER_RUN; i++) {
    let selectedId: number | undefined;
    try {
      const result = await generateNextDue(asOf, failedSchedules, id => { selectedId = id; }, groupId);
      if (result.kind === 'none') break;
      if (result.kind === 'advanced' && result.expenseId !== undefined) {
        generated++;
        publish(result.groupId, 'expense_created', { expenseId: result.expenseId, scheduleId: result.scheduleId });
      } else {
        publish(result.groupId, 'recurring_updated', { scheduleId: result.scheduleId });
      }
    } catch (error) {
      if (selectedId === undefined) throw error;
      // An unexpected failure rolls back the occurrence; retry next tick but
      // don't starve other schedules in this batch.
      failedSchedules.push(selectedId);
      console.error(`Could not generate recurring schedule #${selectedId}:`, error);
    }
  }
  return generated;
}

/** Start after the migrations complete. Returns a stop function for shutdown. */
export function startRecurringScheduler(): () => void {
  let running = false;
  let stopped = false;
  const tick = async () => {
    if (running || stopped) return;
    running = true;
    try {
      await runRecurringExpenses();
    } catch (error) {
      console.error('Recurring expense scheduler failed:', error);
    } finally {
      running = false;
    }
  };
  void tick();
  const timer = setInterval(() => { void tick(); }, SCHEDULER_INTERVAL_MS);
  timer.unref();
  return () => { stopped = true; clearInterval(timer); };
}
