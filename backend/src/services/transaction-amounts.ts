import { getRate } from './exchange-rate';

export class TransactionValidationError extends Error {}

const MAX_CENTS = 999_999_999_999; // DECIMAL(12,2)

export function moneyCents(value: unknown): number {
  if ((typeof value !== 'string' && typeof value !== 'number') || String(value).trim() === '') {
    throw new TransactionValidationError('Enter a valid amount');
  }
  // Validate decimal strings before converting: Number() otherwise accepts
  // exponent/hex syntax and can silently round a tiny sub-cent value.
  if (typeof value === 'string' && !/^(?:\d+\.?\d{0,2}|\.\d{1,2})$/.test(value.trim())) {
    throw new TransactionValidationError('Amounts must be non-negative and have at most two decimal places');
  }
  const number = Number(value);
  const cents = Math.round(number * 100);
  // Allow floating-point arithmetic noise of a representable cent value,
  // but not the much larger fixed tolerance that previously rounded sub-cents.
  const roundingNoise = Number.EPSILON * Math.max(1, Math.abs(number));
  if (!Number.isFinite(number) || number < 0 || cents > MAX_CENTS || Math.abs(cents / 100 - number) > roundingNoise) {
    throw new TransactionValidationError('Amounts must be non-negative and have at most two decimal places');
  }
  return cents;
}

export function positiveMoneyCents(value: unknown): number {
  const cents = moneyCents(value);
  if (cents === 0) throw new TransactionValidationError('Amount must be a positive number');
  return cents;
}

export interface ExpensePayer {
  userId: number;
  amount: number;
}

/** Every contributor must be a unique member and pay a positive, exact amount. */
export function expensePayers(
  amountCents: number,
  groupMemberIds: number[],
  payerId: unknown,
  payers: unknown,
): ExpensePayer[] {
  const entries = payers === undefined ? [{ userId: payerId, amount: amountCents / 100 }] : payers;
  if (!Array.isArray(entries) || entries.length === 0) {
    throw new TransactionValidationError('Select at least one payer');
  }
  const members = new Set(groupMemberIds);
  const seen = new Set<number>();
  let total = 0;
  const validated = entries.map(payer => {
    if (!payer || !members.has(payer.userId) || seen.has(payer.userId)) {
      throw new TransactionValidationError('Select unique group members as payers');
    }
    seen.add(payer.userId);
    const cents = positiveMoneyCents(payer.amount);
    total += cents;
    return { userId: payer.userId, amount: cents / 100 };
  });
  if (total !== amountCents) {
    throw new TransactionValidationError('Payer amounts must add up to the expense amount');
  }
  return validated;
}

interface Split {
  userId: number;
  amount: number;
  percentage?: number;
}

/** Validate before writing, ensuring every split is eligible and the total equals the expense. */
export function expenseSplits(
  amountCents: number,
  method: unknown,
  groupMemberIds: number[],
  memberIds: unknown,
  splits: unknown,
): Split[] {
  const validMembers = new Set(groupMemberIds);
  if (method === 'equal') {
    const ids = memberIds === undefined ? groupMemberIds : memberIds;
    if (!Array.isArray(ids) || ids.length === 0 || !ids.every(id => validMembers.has(id)) ||
        new Set(ids).size !== ids.length) {
      throw new TransactionValidationError('Select one or more unique group members to split the expense');
    }
    const share = Math.floor(amountCents / ids.length);
    const remainder = amountCents - share * ids.length;
    return ids.map((id, i) => ({ userId: id, amount: (share + (i === 0 ? remainder : 0)) / 100 }));
  }

  if (method !== 'custom' && method !== 'percentage') {
    throw new TransactionValidationError('Invalid split method');
  }
  if (!Array.isArray(splits) || splits.length === 0) {
    throw new TransactionValidationError('Select one or more group members to split the expense');
  }
  const seen = new Set<number>();
  let total = 0;
  let percentageTotal = 0;
  const validated = splits.map(split => {
    if (!split || !validMembers.has(split.userId) || seen.has(split.userId)) {
      throw new TransactionValidationError('Select unique group members to split the expense');
    }
    seen.add(split.userId);
    const cents = moneyCents(split.amount);
    total += cents;
    const entry: Split = { userId: split.userId, amount: cents / 100 };
    if (method === 'percentage') {
      const percentage = moneyCents(split.percentage);
      if (percentage > 10000) throw new TransactionValidationError('Each percentage must be between 0 and 100');
      percentageTotal += percentage;
      entry.percentage = percentage / 100;
    }
    return entry;
  });
  // Explicit selected members and submitted rows are two representations
  // of the same participants. Reject a mismatch instead of silently charging
  // a different set of people; older clients may omit memberIds entirely.
  if (memberIds !== undefined && (
    !Array.isArray(memberIds) || memberIds.length !== seen.size ||
    new Set(memberIds).size !== memberIds.length || !memberIds.every(id => seen.has(id))
  )) {
    throw new TransactionValidationError('Split rows must match the selected group members');
  }
  if (total !== amountCents) throw new TransactionValidationError('Split amounts must add up to the expense amount');
  if (method === 'percentage') {
    if (percentageTotal !== 10000) throw new TransactionValidationError('Percentages must add up to 100%');
    // Match the form's largest-remainder allocation (input order breaks
    // ties), so the displayed percentages and recorded cents cannot disagree.
    const products = validated.map(entry => BigInt(amountCents) * BigInt(Math.round(entry.percentage! * 100)));
    const shares = products.map(product => Number(product / 10000n));
    const left = amountCents - shares.reduce((sum, share) => sum + share, 0);
    const order = products.map((product, i) => ({ i, remainder: Number(product % 10000n) }))
      .sort((a, b) => b.remainder - a.remainder || a.i - b.i);
    for (let i = 0; i < left; i++) shares[order[i].i]++;
    if (validated.some((entry, i) => moneyCents(entry.amount) !== shares[i])) {
      throw new TransactionValidationError('Split amounts must match their percentages');
    }
  }
  return validated;
}

interface GroupCurrency {
  base_currency: string;
  multi_currency: boolean;
}

interface StoredCurrency {
  currency?: string;
  fx_rate?: string | number;
  amount?: string | number;
  amount_in_base?: string | number;
}

/** Convert once at the transaction rate, never assuming unlike currencies are equal. */
export async function transactionCurrency(
  group: GroupCurrency,
  amountCents: number,
  requestedCurrency: unknown,
  requestedRate: unknown,
  existing?: StoredCurrency,
) {
  const base = group.base_currency;
  const currency = requestedCurrency ?? existing?.currency ?? base;
  if (typeof currency !== 'string' || !/^[A-Z]{3}$/.test(currency)) {
    throw new TransactionValidationError('Invalid currency');
  }
  if (!group.multi_currency && currency !== base && currency !== existing?.currency) {
    throw new TransactionValidationError('Enable multi-currency to record this currency');
  }

  let rate: number;
  if (currency === base) {
    rate = 1;
  } else if (requestedRate !== undefined) {
    rate = Number(requestedRate);
  } else if (existing?.currency === currency && existing.fx_rate != null) {
    rate = Number(existing.fx_rate);
  } else {
    try {
      rate = await getRate(currency, base);
    } catch {
      throw new TransactionValidationError(`Exchange rate unavailable for ${currency} to ${base}`);
    }
  }
  // Match the persisted DECIMAL(12,6) precision so editing doesn't change history.
  rate = Math.round(rate * 1_000_000) / 1_000_000;
  if (!Number.isFinite(rate) || rate <= 0 || rate >= 1_000_000) {
    throw new TransactionValidationError('Exchange rate must be a valid positive number');
  }
  // Older records may have used a more precise rate than the six decimal
  // places stored in fx_rate. A non-financial edit must not reprice them.
  if (existing?.currency === currency && Number(existing.fx_rate) === rate &&
      existing.amount != null && moneyCents(existing.amount) === amountCents &&
      existing.amount_in_base != null) {
    return { currency, rate, amountInBase: moneyCents(existing.amount_in_base) / 100 };
  }
  // Use scaled integers for cent rounding without floating-point drift.
  const rateMicros = BigInt(Math.round(rate * 1_000_000));
  const baseCents = (BigInt(amountCents) * rateMicros + 500_000n) / 1_000_000n;
  if (baseCents > BigInt(MAX_CENTS)) {
    throw new TransactionValidationError('Converted amount is too large');
  }
  return { currency, rate, amountInBase: Number(baseCents) / 100 };
}
