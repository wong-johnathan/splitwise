import { describe, expect, it } from 'vitest';
import { decimalCents, equalShares, percentageShares, proportionalBasisPoints, reconcileRemainingShare } from '../expense-splits';

describe('expense-split cents', () => {
  it('only accepts non-negative two-decimal amounts in the database range', () => {
    expect(decimalCents('12.34')).toBe(1234);
    expect(decimalCents('.05')).toBe(5);
    expect(decimalCents('0')).toBe(0);
    expect(decimalCents('9999999999.99')).toBe(999999999999);
    for (const invalid of ['-1', 'foo', 'NaN', '', '1.001', '1e9', '10000000000']) {
      expect(decimalCents(invalid)).toBeNull();
    }
  });

  it('matches backend equal-share cent allocation', () => {
    expect(equalShares(0, 0)).toEqual([]);
    expect(equalShares(1000, 3)).toEqual([334, 333, 333]);
    expect(equalShares(2, 3)).toEqual([2, 0, 0]);
  });

  it('allocates a remaining share in exact integer units', () => {
    const result = reconcileRemainingShare([1, 2, 3], { 1: '4.00', 2: '2.01', 3: '99.00' }, 3, 1000);
    expect(result).toMatchObject({ remainingMemberId: 3, values: [400, 201, 399], total: 1000, issue: null });
    expect(reconcileRemainingShare([1], {}, 3, 1000)).toMatchObject({ remainingMemberId: 1, values: [1000], total: 1000, issue: null });
    expect(reconcileRemainingShare([1, 2], { 1: '11', 2: '0' }, 2, 1000)).toMatchObject({ values: [1100, null], issue: 'overallocated' });
    expect(reconcileRemainingShare([1, 2], { 1: '', 2: '0' }, 2, 1000)).toMatchObject({ values: [null, null], invalidMemberIds: [1], issue: 'invalid' });
    expect(reconcileRemainingShare([1, 2], { 1: '66.67' }, 2, 10000, 10000)).toMatchObject({ values: [6667, 3333], total: 10000, issue: null });
    expect(reconcileRemainingShare([1, 2], { 1: '100.01' }, 2, 10000, 10000)).toMatchObject({ invalidMemberIds: [1], issue: 'invalid' });
  });

  it('converts exact cent shares into a complete percentage allocation', () => {
    expect(proportionalBasisPoints([400, 600])).toEqual([4000, 6000]);
    expect(proportionalBasisPoints([100, 100, 100])).toEqual([3334, 3333, 3333]);
    expect(proportionalBasisPoints([0, 0, 0])).toEqual([3334, 3333, 3333]);
    const shares = [100000000001, 200000000001, 699999999997];
    expect(proportionalBasisPoints(shares).reduce((sum, point) => sum + point, 0)).toBe(10000);
  });

  it('allocates percentages exactly, including cents rounding to zero', () => {
    expect(percentageShares(1, [5000, 5000])).toEqual([1, 0]);
    expect(percentageShares(1001, [3333, 3333, 3334])).toEqual([334, 333, 334]);
    expect(percentageShares(999999999999, [2575, 7425]).reduce((a, b) => a + b, 0)).toBe(999999999999);
  });
});
