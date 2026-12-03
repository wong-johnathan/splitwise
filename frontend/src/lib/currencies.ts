export const SUPPORTED_CURRENCIES = [
  { code: 'SGD', name: 'Singapore Dollar', symbol: 'S$' },
  { code: 'IDR', name: 'Indonesian Rupiah', symbol: 'Rp' },
  { code: 'THB', name: 'Thai Baht', symbol: '฿' },
  { code: 'MYR', name: 'Malaysian Ringgit', symbol: 'RM' },
  { code: 'CNY', name: 'Chinese Yuan', symbol: '¥' },
  { code: 'HKD', name: 'Hong Kong Dollar', symbol: 'HK$' },
  { code: 'USD', name: 'US Dollar', symbol: '$' },
  { code: 'JPY', name: 'Japanese Yen', symbol: '¥' },
  { code: 'TWD', name: 'Taiwan Dollar', symbol: 'NT$' },
  { code: 'EUR', name: 'Euro', symbol: '€' },
  { code: 'AUD', name: 'Australian Dollar', symbol: 'A$' },
  { code: 'KRW', name: 'South Korean Won', symbol: '₩' },
  { code: 'VND', name: 'Vietnamese Dong', symbol: '₫' },
];

export function getCurrencySymbol(code: string): string {
  return SUPPORTED_CURRENCIES.find(c => c.code === code)?.symbol || code;
}

export function formatCurrencyByCode(amount: number, code: string): string {
  const symbol = getCurrencySymbol(code);
  if (!Number.isFinite(amount)) return '—';
  // The ledger stores two decimal places, even for currencies usually used as
  // whole units. Never hide a non-zero fractional balance from the user.
  const cents = Math.round(Math.abs(amount) * 100);
  const wholeOnly = ['IDR', 'VND', 'KRW', 'JPY'].includes(code) && cents % 100 === 0;
  const formatted = (cents / 100).toLocaleString('en-US', {
    minimumFractionDigits: wholeOnly ? 0 : 2,
    maximumFractionDigits: wholeOnly ? 0 : 2,
  });
  return `${amount < 0 && cents !== 0 ? '-' : ''}${symbol}${symbol === code ? ' ' : ''}${formatted}`;
}
