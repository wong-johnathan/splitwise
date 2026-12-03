export type SplitMethod = 'equal' | 'percentage' | 'custom';

export const MAX_EXPENSE_AMOUNT = 9_999_999_999.99;

// Expenses and split values are stored to two decimal places in the database.
export function decimalCents(value: string): number | null {
  if (!/^(?:\d+\.?\d{0,2}|\.\d{1,2})$/.test(value.trim())) return null;
  const number = Number(value);
  return Number.isFinite(number) && number <= MAX_EXPENSE_AMOUNT ? Math.round(number * 100) : null;
}

export function equalShares(totalCents: number, count: number): number[] {
  if (count === 0) return [];
  const share = Math.floor(totalCents / count);
  // Match the API's equal-split allocation, including leftover cents.
  return Array.from({ length: count }, (_, i) => i === 0 ? share + totalCents % count : share);
}

// Allocate by largest fractional remainder so rounded shares always sum to
// precisely the expense amount. Keep input order for ties.
export function percentageShares(totalCents: number, basisPoints: number[]): number[] {
  const products = basisPoints.map((points) => BigInt(totalCents) * BigInt(points));
  const shares = products.map((product) => Number(product / 10_000n));
  const unallocated = totalCents - shares.reduce((sum, share) => sum + share, 0);
  const order = products.map((product, i) => ({ i, remainder: Number(product % 10_000n) }))
    .sort((a, b) => b.remainder - a.remainder || a.i - b.i);
  for (let i = 0; i < unallocated && i < order.length; i++) shares[order[i].i]++;
  return shares;
}
