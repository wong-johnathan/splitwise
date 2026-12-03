import { describe, expect, it } from 'vitest';
import { decimalCents, equalShares, percentageShares } from '../expense-splits';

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

  it('allocates percentages exactly, including cents rounding to zero', () => {
    expect(percentageShares(1, [5000, 5000])).toEqual([1, 0]);
    expect(percentageShares(1001, [3333, 3333, 3334])).toEqual([334, 333, 334]);
    expect(percentageShares(999999999999, [2575, 7425]).reduce((a, b) => a + b, 0)).toBe(999999999999);
  });
});
