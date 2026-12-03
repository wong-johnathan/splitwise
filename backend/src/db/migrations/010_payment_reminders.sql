-- In-app payment reminders are opt-in, with no external notification delivery.
CREATE TABLE IF NOT EXISTS reminder_preferences (
    user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    enabled BOOLEAN NOT NULL DEFAULT FALSE,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS payment_reminders (
    id SERIAL PRIMARY KEY,
    group_id INTEGER NOT NULL REFERENCES groups(id) ON DELETE CASCADE,
    sender_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    recipient_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    amount NUMERIC(18, 2) NOT NULL CHECK (amount > 0),
    currency VARCHAR(3) NOT NULL,
    sent_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    read_at TIMESTAMPTZ,
    CHECK (sender_id <> recipient_id)
);

CREATE INDEX IF NOT EXISTS payment_reminders_inbox_idx
  ON payment_reminders (recipient_id, sent_at DESC, id DESC);
CREATE INDEX IF NOT EXISTS payment_reminders_unread_idx
  ON payment_reminders (recipient_id) WHERE read_at IS NULL;
CREATE INDEX IF NOT EXISTS payment_reminders_cooldown_idx
  ON payment_reminders (group_id, sender_id, recipient_id, sent_at DESC);
