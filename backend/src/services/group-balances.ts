import { query } from '../db/pool';

interface BalanceRow {
  group_id: number;
  user_id: number;
  name: string;
  currency: string;
  net_balance: string;
  base_balance: string;
}

/**
 * Shared ledger for dashboard, group detail and simplified debts. Each movement
 * contributes in its native currency and in the group's stored base currency.
 * Use UNION ALL, not joins on currency: a member may owe money in a currency
 * they have never paid in.
 */
export const GROUP_BALANCES_SQL = `
  WITH split_shares AS (
    SELECT e.group_id, es.user_id, e.id AS expense_id,
           COALESCE(e.currency, g.base_currency) AS currency,
           es.amount, e.amount AS expense_amount,
           COALESCE(e.amount_in_base, e.amount) AS expense_base,
           TRUNC(COALESCE(e.amount_in_base, e.amount) * es.amount / e.amount, 2) AS base_share,
           SUM(es.amount) OVER (PARTITION BY e.id) AS split_total,
           ROW_NUMBER() OVER (PARTITION BY e.id ORDER BY (es.amount = 0), es.id) AS split_order
    FROM expense_splits es
    JOIN expenses e ON e.id = es.expense_id
    JOIN groups g ON g.id = e.group_id
    WHERE e.group_id = ANY($1::int[])
  ), converted_splits AS (
    SELECT *, base_share + CASE
      WHEN split_order = 1 AND split_total = expense_amount
        THEN expense_base - SUM(base_share) OVER (PARTITION BY expense_id)
      ELSE 0 END AS base_amount
    FROM split_shares
  ), ledger AS (
    SELECT e.group_id, e.paid_by AS user_id, COALESCE(e.currency, g.base_currency) AS currency,
           e.amount, COALESCE(e.amount_in_base, e.amount) AS base_amount
    FROM expenses e JOIN groups g ON g.id = e.group_id
    WHERE e.group_id = ANY($1::int[])
    UNION ALL
    SELECT group_id, user_id, currency, -amount, -base_amount FROM converted_splits
    UNION ALL
    SELECT p.group_id, p.from_user, COALESCE(p.currency, g.base_currency),
           p.amount, COALESCE(p.amount_in_base, p.amount)
    FROM payments p JOIN groups g ON g.id = p.group_id
    WHERE p.group_id = ANY($1::int[])
    UNION ALL
    SELECT p.group_id, p.to_user, COALESCE(p.currency, g.base_currency),
           -p.amount, -COALESCE(p.amount_in_base, p.amount)
    FROM payments p JOIN groups g ON g.id = p.group_id
    WHERE p.group_id = ANY($1::int[])
  ), currency_balances AS (
    SELECT group_id, user_id, currency, SUM(amount) AS net_balance, SUM(base_amount) AS base_balance
    FROM ledger GROUP BY group_id, user_id, currency
  )
  SELECT gm.group_id, gm.user_id, u.name,
         COALESCE(cb.currency, g.base_currency) AS currency,
         COALESCE(cb.net_balance, 0) AS net_balance,
         SUM(COALESCE(cb.base_balance, 0)) OVER (PARTITION BY gm.group_id, gm.user_id) AS base_balance
  FROM group_members gm
  JOIN users u ON u.id = gm.user_id
  JOIN groups g ON g.id = gm.group_id
  LEFT JOIN currency_balances cb ON cb.group_id = gm.group_id AND cb.user_id = gm.user_id
  WHERE gm.group_id = ANY($1::int[])
    AND ($2::int IS NULL OR gm.user_id = $2)
  ORDER BY gm.group_id, u.name, currency
`;

export async function getGroupBalances(groupIds: number[], userId?: number) {
  if (groupIds.length === 0) return new Map<number, GroupBalances>();
  const result = await query(GROUP_BALANCES_SQL, [groupIds, userId ?? null]);
  const groups = new Map<number, GroupBalances>();
  for (const row of result.rows as BalanceRow[]) {
    let group = groups.get(row.group_id);
    if (!group) {
      group = { balances: [], perCurrencyBalances: [] };
      groups.set(row.group_id, group);
    }
    if (!group.balances.some(balance => balance.userId === row.user_id)) {
      group.balances.push({ userId: row.user_id, name: row.name, balance: Number(row.base_balance) });
    }
    group.perCurrencyBalances.push({
      userId: row.user_id, name: row.name, currency: row.currency, balance: Number(row.net_balance),
    });
  }
  return groups;
}

interface GroupBalances {
  balances: { userId: number; name: string; balance: number }[];
  perCurrencyBalances: { userId: number; name: string; currency: string; balance: number }[];
}
