-- Native-currency contributions to an expense. The original expenses.paid_by
-- remains the first payer for compatibility; expense_payers is the ledger.
CREATE TABLE IF NOT EXISTS expense_payers (
  id SERIAL PRIMARY KEY,
  expense_id INTEGER NOT NULL REFERENCES expenses(id) ON DELETE CASCADE,
  user_id INTEGER NOT NULL REFERENCES users(id),
  amount DECIMAL(12,2) NOT NULL CHECK (amount > 0),
  UNIQUE(expense_id, user_id)
);

-- Backfill only expenses without any payer rows. Re-running the migration must
-- not overwrite or add to the contributions of an existing multi-payer expense.
INSERT INTO expense_payers (expense_id, user_id, amount)
SELECT e.id, e.paid_by, e.amount FROM expenses e
WHERE NOT EXISTS (SELECT 1 FROM expense_payers ep WHERE ep.expense_id = e.id)
ON CONFLICT (expense_id, user_id) DO NOTHING;
