import { TransactionValidationError } from './transaction-amounts';

/** Older clients can omit the revision, but a supplied one must be a positive integer. */
export function parseExpectedRevision(raw: unknown, fromQuery = false): number | undefined {
  if (raw === undefined) return undefined;
  const value = fromQuery && typeof raw === 'string' && /^\d+$/.test(raw) ? Number(raw) : raw;
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 1 || value > 2147483647) {
    throw new TransactionValidationError('expectedRevision must be a positive integer');
  }
  return value;
}

export class TransactionConflictError extends Error {
  constructor(entity: 'expense' | 'payment') {
    super(`This ${entity} has changed since you opened it. Refresh to review the latest version before trying again.`);
  }
}

export function checkExpectedRevision(entity: 'expense' | 'payment', expected: number | undefined, current: number) {
  if (expected !== undefined && expected !== current) throw new TransactionConflictError(entity);
}
