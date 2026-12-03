-- The template is an immutable snapshot so deleting or editing the source
-- expense cannot unexpectedly alter future scheduled copies.
CREATE TABLE IF NOT EXISTS recurring_expenses (
  id SERIAL PRIMARY KEY,
  group_id INTEGER NOT NULL REFERENCES groups(id) ON DELETE CASCADE,
  source_expense_id INTEGER REFERENCES expenses(id) ON DELETE SET NULL,
  created_by INTEGER NOT NULL REFERENCES users(id),
  description TEXT NOT NULL,
  amount DECIMAL(12,2) NOT NULL CHECK (amount > 0),
  currency VARCHAR(3) NOT NULL,
  base_currency VARCHAR(3) NOT NULL,
  amount_in_base DECIMAL(12,2) NOT NULL CHECK (amount_in_base >= 0),
  fx_rate DECIMAL(12,6) NOT NULL CHECK (fx_rate > 0),
  paid_by INTEGER NOT NULL REFERENCES users(id),
  category_id INTEGER REFERENCES categories(id) ON DELETE SET NULL,
  split_method split_method NOT NULL DEFAULT 'equal',
  splits JSONB NOT NULL CHECK (jsonb_typeof(splits) = 'array'),
  payers JSONB NOT NULL CHECK (jsonb_typeof(payers) = 'array'),
  frequency TEXT NOT NULL CHECK (frequency IN ('weekly', 'monthly', 'yearly')),
  next_date DATE NOT NULL,
  anchor_day SMALLINT NOT NULL CHECK (anchor_day BETWEEN 1 AND 31),
  anchor_month SMALLINT NOT NULL CHECK (anchor_month BETWEEN 1 AND 12),
  active BOOLEAN NOT NULL DEFAULT TRUE,
  last_generated_date DATE,
  last_error TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_recurring_group ON recurring_expenses(group_id);
CREATE INDEX IF NOT EXISTS idx_recurring_due ON recurring_expenses(next_date, id) WHERE active;

-- An occurrence remains recorded even if the generated expense is deleted.
-- Retrying a missed or duplicate worker cannot generate the same date twice.
CREATE TABLE IF NOT EXISTS recurring_expense_occurrences (
  schedule_id INTEGER NOT NULL REFERENCES recurring_expenses(id) ON DELETE CASCADE,
  scheduled_date DATE NOT NULL,
  expense_id INTEGER UNIQUE REFERENCES expenses(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (schedule_id, scheduled_date)
);
