import { describe, expect, it } from 'vitest';
import { basePaymentAmount, parsePaymentAmount, rateToBase, MAX_PAYMENT_AMOUNT } from '../settlement';

describe('payment math', () => {
  it('rounds converted amounts at the same precision as the persisted ledger', () => {
    expect(basePaymentAmount(1, 1.005)).toBe(1.01);
    expect(basePaymentAmount(0.01, 0.49)).toBe(0);
    expect(basePaymentAmount(MAX_PAYMENT_AMOUNT, 1)).toBe(MAX_PAYMENT_AMOUNT);
    expect(rateToBase(3)).toBe(0.333333);
  });

  it('rejects unavailable or invalid exchange rates and amounts', () => {
    expect(rateToBase(0)).toBeNull();
    expect(rateToBase(Infinity)).toBeNull();
    expect(rateToBase(-1)).toBeNull();
    expect(parsePaymentAmount('')).toBeNull();
    expect(parsePaymentAmount('1e3')).toBeNull();
    expect(parsePaymentAmount('0.001')).toBeNull();
    expect(parsePaymentAmount('0')).toBeNull();
    expect(parsePaymentAmount('10000000000')).toBeNull();
    expect(parsePaymentAmount('9999999999.99')).toBe(MAX_PAYMENT_AMOUNT);
    expect(parsePaymentAmount('.25')).toBe(0.25);
  });
});
