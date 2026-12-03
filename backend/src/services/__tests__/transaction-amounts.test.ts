import { expensePayers, expenseSplits, positiveMoneyCents, transactionCurrency } from '../transaction-amounts';
import { getRate } from '../exchange-rate';
jest.mock('../exchange-rate', () => ({ getRate: jest.fn() }));
const mockGetRate = getRate as jest.Mock;

describe('transaction amounts', () => {
  beforeEach(() => mockGetRate.mockReset());

  it('supports legacy single payer and exact multi-payer contributions', () => {
    expect(expensePayers(1000, [1, 2], 1, undefined)).toEqual([{ userId: 1, amount: 10 }]);
    expect(expensePayers(1000, [1, 2], undefined, [
      { userId: 2, amount: 6.67 }, { userId: 1, amount: 3.33 },
    ])).toEqual([{ userId: 2, amount: 6.67 }, { userId: 1, amount: 3.33 }]);
  });

  it('rejects duplicate, invalid or incomplete payer contributions', () => {
    const validate = (payers: unknown) => expensePayers(1000, [1, 2], 1, payers);
    expect(() => validate([])).toThrow('Select at least one payer');
    expect(() => validate([{ userId: 1, amount: 5 }, { userId: 1, amount: 5 }])).toThrow('unique group members');
    expect(() => validate([{ userId: 3, amount: 10 }])).toThrow('unique group members');
    expect(() => validate([{ userId: 1, amount: 0 }, { userId: 2, amount: 10 }])).toThrow('positive number');
    expect(() => validate([{ userId: 1, amount: 10.01 }])).toThrow('Payer amounts must add up');
    expect(() => validate([{ userId: 1, amount: 9.99 }])).toThrow('Payer amounts must add up');
  });

  it('uses exact cent arithmetic for equal splits and retains zero shares', () => {
    expect(expenseSplits(100, 'equal', [1, 2, 3], [1, 2, 3], undefined)).toEqual([
      { userId: 1, amount: 0.34 }, { userId: 2, amount: 0.33 }, { userId: 3, amount: 0.33 },
    ]);
    expect(expenseSplits(1, 'equal', [1, 2], undefined, undefined)).toEqual([
      { userId: 1, amount: 0.01 }, { userId: 2, amount: 0 },
    ]);
  });

  it('rejects sub-cent amounts and prevents partial or excessive custom splits', () => {
    expect(() => positiveMoneyCents('0.001')).toThrow();
    expect(() => positiveMoneyCents('1foo')).toThrow();
    expect(() => expenseSplits(100, 'custom', [1, 2], undefined, [
      { userId: 1, amount: 0.99 },
    ])).toThrow('Split amounts must add up');
    expect(() => expenseSplits(100, 'custom', [1, 2], undefined, [
      { userId: 1, amount: 1.01 },
    ])).toThrow('Split amounts must add up');
  });

  it('retains selected percentage splits that round to zero', () => {
    const splits = [
      { userId: 1, amount: 0.01, percentage: 50 },
      { userId: 2, amount: 0, percentage: 50 },
    ];
    expect(expenseSplits(1, 'percentage', [1, 2], undefined, splits)).toEqual(splits);
    expect(() => expenseSplits(100, 'percentage', [1, 2], undefined, [
      { userId: 1, amount: 0.7, percentage: 50 }, { userId: 2, amount: 0.3, percentage: 50 },
    ])).toThrow('Split amounts must match');
    expect(() => expenseSplits(1, 'percentage', [1, 2], undefined, [
      { ...splits[0], percentage: 49 }, splits[1],
    ])).toThrow('Percentages must add up');
  });

  it('does not accept duplicate participants or an empty explicit selection', () => {
    expect(() => expenseSplits(100, 'equal', [1, 2], [1, 1], undefined)).toThrow();
    expect(() => expenseSplits(100, 'equal', [1, 2], [], undefined)).toThrow();
    expect(() => expenseSplits(100, 'custom', [1, 2], undefined, [
      { userId: 3, amount: 1 },
    ])).toThrow();
  });

  it('defaults to the actual base currency, including single-currency groups', async () => {
    expect(await transactionCurrency({ base_currency: 'EUR', multi_currency: false }, 101, undefined, undefined))
      .toEqual({ currency: 'EUR', rate: 1, amountInBase: 1.01 });
    expect(mockGetRate).not.toHaveBeenCalled();
  });

  it('uses stored rates for unchanged currencies and rounds base cents at the persisted rate', async () => {
    const group = { base_currency: 'EUR', multi_currency: true };
    expect(await transactionCurrency(group, 251, 'USD', 0.8)).toEqual({
      currency: 'USD', rate: 0.8, amountInBase: 2.01,
    });
    expect(await transactionCurrency(group, 500, undefined, undefined, { currency: 'USD', fx_rate: '0.800000' }))
      .toEqual({ currency: 'USD', rate: 0.8, amountInBase: 4 });
    expect(await transactionCurrency(group, 500, 'USD', 0.8, {
      currency: 'USD', fx_rate: '0.800000', amount: '5.00', amount_in_base: '4.01',
    })).toEqual({ currency: 'USD', rate: 0.8, amountInBase: 4.01 });
    expect(mockGetRate).not.toHaveBeenCalled();
    mockGetRate.mockResolvedValue(0.42);
    expect(await transactionCurrency(group, 200, 'SGD', undefined)).toEqual({
      currency: 'SGD', rate: 0.42, amountInBase: 0.84,
    });
    expect(mockGetRate).toHaveBeenCalledWith('SGD', 'EUR');
  });

  it('rejects missing or invalid foreign exchange rates rather than silently assuming parity', async () => {
    const group = { base_currency: 'EUR', multi_currency: true };
    mockGetRate.mockRejectedValue(new Error('offline'));
    await expect(transactionCurrency(group, 100, 'USD', undefined)).rejects.toThrow('Exchange rate unavailable');
    await expect(transactionCurrency(group, 100, 'USD', 0)).rejects.toThrow('Exchange rate must be');
  });
});
