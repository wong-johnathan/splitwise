-- Archiving is a reversible group-wide status. Existing ledgers stay intact.
ALTER TABLE groups ADD COLUMN IF NOT EXISTS archived_at TIMESTAMPTZ;

-- One replaceable, time-limited invite per group. Never persist the share token.
CREATE TABLE IF NOT EXISTS group_invites (
  group_id INTEGER PRIMARY KEY REFERENCES groups(id) ON DELETE CASCADE,
  token_hash CHAR(64) NOT NULL UNIQUE,
  expires_at TIMESTAMPTZ NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
