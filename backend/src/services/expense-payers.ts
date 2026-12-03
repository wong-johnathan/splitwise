import { PoolClient } from 'pg';
import { query } from '../db/pool';
import { ExpensePayer } from './transaction-amounts';

/**
 * Compute each contributor's native and base-currency amount. The legacy
 * paid_by fallback also covers fixtures/direct inserts without payer rows.
 * Assign leftover base cents deterministically (prefer split order so a
 * participant paying exactly their split does not acquire artificial debt),
 * ensuring the full converted expense is credited exactly once.
 *
 * filter is a static SQL predicate supplied by the caller (not user input).
 */
export function expensePayerCTEs(filter: string) {
  return `
    payer_rows AS (
      SELECT e.group_id, e.id AS expense_id,
             COALESCE(ep.user_id, e.paid_by) AS user_id,
             COALESCE(ep.amount, e.amount) AS amount,
             COALESCE(ep.id, 0) AS payer_id,
             es.id AS split_id,
             COALESCE(e.currency, g.base_currency) AS currency,
             e.amount AS expense_amount,
             COALESCE(e.amount_in_base, e.amount) AS expense_base
      FROM expenses e
      JOIN groups g ON g.id = e.group_id
      LEFT JOIN expense_payers ep ON ep.expense_id = e.id
      LEFT JOIN expense_splits es ON es.expense_id = e.id AND es.user_id = COALESCE(ep.user_id, e.paid_by)
      WHERE ${filter}
    ), payer_shares AS (
      SELECT *,
             TRUNC(expense_base * amount / expense_amount, 2) AS base_share,
             SUM(amount) OVER (PARTITION BY expense_id) AS payer_total,
             ROW_NUMBER() OVER (PARTITION BY expense_id ORDER BY split_id NULLS LAST, payer_id) AS rounding_order
      FROM payer_rows
    ), converted_payers AS (
      SELECT *, base_share + CASE
        WHEN rounding_order = 1 AND payer_total = expense_amount
          THEN expense_base - SUM(base_share) OVER (PARTITION BY expense_id)
        ELSE 0 END AS base_amount
      FROM payer_shares
    )
  `;
}

interface ExpensePayerRow {
  user_id: number;
  name: string;
  amount: number;
  amount_in_base: number;
}

export async function getExpensePayers(expenseIds: number[], client?: PoolClient): Promise<Map<number, ExpensePayerRow[]>> {
  const payers = new Map<number, ExpensePayerRow[]>();
  if (expenseIds.length === 0) return payers;
  const sql = `
    WITH ${expensePayerCTEs('e.id = ANY($1::int[])')}
    SELECT cp.expense_id, cp.user_id, u.name, cp.amount, cp.base_amount
    FROM converted_payers cp
    JOIN users u ON u.id = cp.user_id
    ORDER BY cp.expense_id, cp.payer_id
  `;
  const { rows } = client ? await client.query(sql, [expenseIds]) : await query(sql, [expenseIds]);
  for (const row of rows) {
    const contributions = payers.get(row.expense_id) ?? [];
    contributions.push({
      user_id: row.user_id,
      name: row.name,
      amount: Number(row.amount),
      amount_in_base: Number(row.base_amount),
    });
    payers.set(row.expense_id, contributions);
  }
  return payers;
}

/** Write validated contributions in input order inside the expense transaction. */
export async function writeExpensePayers(client: PoolClient, expenseId: number, payers: ExpensePayer[]) {
  for (const payer of payers) {
    await client.query(
      'INSERT INTO expense_payers (expense_id, user_id, amount) VALUES ($1, $2, $3)',
      [expenseId, payer.userId, payer.amount]
    );
  }
}
