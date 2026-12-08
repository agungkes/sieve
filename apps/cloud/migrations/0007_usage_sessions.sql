-- Daily usage totals as last reported by each machine; a report replaces the row for its (user, machine, day).
CREATE TABLE usage_daily (
  project_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  machine_id TEXT NOT NULL,
  day TEXT NOT NULL,
  output_raw INTEGER NOT NULL,
  output_sent INTEGER NOT NULL,
  sdk_read INTEGER NOT NULL,
  sdk_printed INTEGER NOT NULL,
  calls INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (project_id, user_id, machine_id, day)
);
CREATE INDEX usage_daily_project_day ON usage_daily (project_id, day);

-- Session digests (redacted, at most a few KB) reported by local servers. Only the user who recorded a session reads it.
CREATE TABLE sessions (
  project_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  id TEXT NOT NULL,
  machine_id TEXT NOT NULL,
  agent TEXT NOT NULL,
  started_at INTEGER NOT NULL,
  ended_at INTEGER NOT NULL,
  events INTEGER NOT NULL,
  digest TEXT NOT NULL,
  received_at INTEGER NOT NULL,
  PRIMARY KEY (project_id, user_id, id)
);
CREATE INDEX sessions_user_ended ON sessions (project_id, user_id, ended_at);
