-- Existing and new transactions begin with a positive revision. Edits compare
-- the observed revision and increment it in the same UPDATE statement.
ALTER TABLE expenses ADD COLUMN IF NOT EXISTS revision INTEGER NOT NULL DEFAULT 1 CHECK (revision > 0);
ALTER TABLE payments ADD COLUMN IF NOT EXISTS revision INTEGER NOT NULL DEFAULT 1 CHECK (revision > 0);

-- A category removal (ON DELETE SET NULL), maintenance, or other non-route
-- writer must invalidate older client snapshots as well. Route updates already
-- assign OLD.revision + 1; assigning that value here does not double-increment.
CREATE OR REPLACE FUNCTION bump_transaction_revision() RETURNS TRIGGER AS $$
BEGIN
  NEW.revision := OLD.revision + 1;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS expenses_bump_revision ON expenses;
CREATE TRIGGER expenses_bump_revision BEFORE UPDATE ON expenses
FOR EACH ROW EXECUTE FUNCTION bump_transaction_revision();

DROP TRIGGER IF EXISTS payments_bump_revision ON payments;
CREATE TRIGGER payments_bump_revision BEFORE UPDATE ON payments
FOR EACH ROW EXECUTE FUNCTION bump_transaction_revision();
