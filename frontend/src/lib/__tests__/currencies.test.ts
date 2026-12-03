import { describe, expect, it } from 'vitest';
import { formatCurrencyByCode } from '../currencies';

describe('formatCurrencyByCode', () => {
  it('formats the currency code with a readable thousands separator', () => {
    expect(formatCurrencyByCode(12345.67, 'SGD')).toBe('S$12,345.67');
    expect(formatCurrencyByCode(-12345.67, 'EUR')).toBe('-€12,345.67');
  });

  it('does not drop fractional amounts in currencies usually shown as whole units', () => {
    expect(formatCurrencyByCode(2345, 'JPY')).toBe('¥2,345');
    expect(formatCurrencyByCode(2345.01, 'JPY')).toBe('¥2,345.01');
  });
});
