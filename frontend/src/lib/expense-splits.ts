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

export type ReconciliationIssue = 'no-members' | 'missing-total' | 'invalid' | 'overallocated';

export interface RemainingShare {
  remainingMemberId: number | null;
  values: (number | null)[];
  fixedTotal: number;
  total: number;
  invalidMemberIds: number[];
  issue: ReconciliationIssue | null;
}

/**
 * Derive one participant's share from all other selected participants.
 * All calculations use integer cents (or integer basis points). Incomplete
 * or overallocated inputs have no remaining value, rather than a negative
 * share or a guess that might hide the error.
 */
export function reconcileRemainingShare(
  memberIds: readonly number[],
  entered: Readonly<Record<number, string>>,
  desiredRemainingId: number | null,
  targetUnits: number | null,
  maxFixedUnits = Math.round(MAX_EXPENSE_AMOUNT * 100),
): RemainingShare {
  const remainingMemberId = desiredRemainingId !== null && memberIds.includes(desiredRemainingId)
    ? desiredRemainingId : memberIds[memberIds.length - 1] ?? null;
  const invalidMemberIds: number[] = [];
  const values = memberIds.map((id) => {
    if (id === remainingMemberId) return null;
    const value = decimalCents(entered[id] ?? '');
    if (value === null || value > maxFixedUnits) {
      invalidMemberIds.push(id);
      return null;
    }
    return value;
  });
  const fixedTotal = values.reduce<number>((sum, value) => sum + (value ?? 0), 0);
  let issue: ReconciliationIssue | null = null;
  if (remainingMemberId === null) issue = 'no-members';
  else if (invalidMemberIds.length > 0) issue = 'invalid';
  else if (targetUnits === null) issue = 'missing-total';
  else if (fixedTotal > targetUnits) issue = 'overallocated';
  else values[memberIds.indexOf(remainingMemberId)] = targetUnits - fixedTotal;

  return {
    remainingMemberId, values, fixedTotal,
    total: values.reduce<number>((sum, value) => sum + (value ?? 0), 0),
    invalidMemberIds, issue,
  };
}

/** Convert existing cent shares to 100.00% without cumulative rounding loss. */
export function proportionalBasisPoints(shares: readonly number[]): number[] {
  if (shares.length === 0) return [];
  if (shares.some((share) => !Number.isSafeInteger(share) || share < 0)) {
    return equalShares(10_000, shares.length);
  }
  const weights = shares.map((share) => BigInt(share));
  const total = weights.reduce((sum, weight) => sum + weight, 0n);
  if (total === 0n) return equalShares(10_000, shares.length);
  const products = weights.map((weight) => weight * 10_000n);
  const points = products.map((product) => Number(product / total));
  const leftover = 10_000 - points.reduce((sum, point) => sum + point, 0);
  const order = products.map((product, i) => ({ i, remainder: product % total }))
    .sort((a, b) => a.remainder === b.remainder ? a.i - b.i : a.remainder > b.remainder ? -1 : 1);
  for (let i = 0; i < leftover; i++) points[order[i].i]++;
  return points;
}
