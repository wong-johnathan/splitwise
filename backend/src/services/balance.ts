export interface Debt {
  fromUser: number;
  toUser: number;
  amount: number;
}

export interface BalanceEntry {
  userId: number;
  balance: number;
}

/**
 * Simplifies debts among group members.
 * Positive balances are owed money; negative balances owe money.
 * Work in integer cents to retain one-cent debts and avoid floating drift.
 * Greedily match the largest remaining creditor and debtor.
 */
export function simplifyDebts(balances: BalanceEntry[]): Debt[] {
  const entries = balances.map(b => ({
    userId: b.userId,
    amount: Math.sign(b.balance) * Math.round(Math.abs(b.balance) * 100),
  }));
  const creditors = entries
    .filter(b => b.amount > 0)
    .sort((a, b) => b.amount - a.amount);
  const debtors = entries
    .filter(b => b.amount < 0)
    .map(b => ({ userId: b.userId, amount: -b.amount }))
    .sort((a, b) => b.amount - a.amount);

  const debts: Debt[] = [];
  let ci = 0;
  let di = 0;

  while (ci < creditors.length && di < debtors.length) {
    const amount = Math.min(creditors[ci].amount, debtors[di].amount);
    debts.push({
      fromUser: debtors[di].userId,
      toUser: creditors[ci].userId,
      amount: amount / 100,
    });
    creditors[ci].amount -= amount;
    debtors[di].amount -= amount;
    if (creditors[ci].amount === 0) ci++;
    if (debtors[di].amount === 0) di++;
  }
  return debts;
}
