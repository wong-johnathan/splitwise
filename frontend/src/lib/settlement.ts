import { formatCurrencyByCode } from '@/lib/currencies';

// Match the payment schema's DECIMAL(12,2) amounts and DECIMAL(12,6) exchange rates.
export const MAX_PAYMENT_AMOUNT = 9_999_999_999.99;

export function parsePaymentAmount(value: string): number | null {
  if (!/^(?:\d+\.?\d{0,2}|\.\d{1,2})$/.test(value)) return null;
  const amount = Number(value);
  return Number.isFinite(amount) && amount > 0 && amount <= MAX_PAYMENT_AMOUNT ? amount : null;
}

export function roundPaymentAmount(amount: number): number {
  return Math.round((amount + Number.EPSILON) * 100) / 100;
}

export function formatPaymentAmount(amount: number, currency: string): string {
  // Include the code as well as the symbol to disambiguate e.g. CNY / JPY.
  return `${formatCurrencyByCode(amount, currency)} ${currency}`;
}

/** Convert with the ledger's cent and micro-rate arithmetic. */
export function basePaymentAmount(amount: number, rate: number): number {
  const amountCents = BigInt(Math.round(amount * 100));
  const rateMicros = BigInt(Math.round(rate * 1_000_000));
  return Number((amountCents * rateMicros + 500_000n) / 1_000_000n) / 100;
}

export function rateToBase(rateFromBase: number): number | null {
  const rate = Math.round((1 / rateFromBase) * 1_000_000) / 1_000_000;
  return Number.isFinite(rate) && rate > 0 && rate < 1_000_000 ? rate : null;
}

export function validPaymentDate(value: string): boolean {
  return value !== '' && Number.isFinite(new Date(value).getTime());
}
