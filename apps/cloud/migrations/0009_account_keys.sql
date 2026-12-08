-- Account keys from `sieve login`: one per machine and user. They can read the profile, list and create projects,
-- and mint project keys; nothing else (no password, account or member changes). Stored as SHA-256 hashes.
CREATE TABLE account_keys (
  id TEXT PRIMARY KEY,
  key_hash TEXT NOT NULL UNIQUE,
  user_id TEXT NOT NULL,
  label TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  last_used_at INTEGER,
  revoked_at INTEGER
);
CREATE INDEX account_keys_user ON account_keys (user_id);
