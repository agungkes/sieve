-- API keys are stored as SHA-256 hashes; each key is bound to exactly one project.
CREATE TABLE api_keys (
  id TEXT PRIMARY KEY,
  key_hash TEXT NOT NULL UNIQUE,
  project_id TEXT NOT NULL,
  label TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL,
  revoked_at INTEGER
);

-- Append-only log. seq is the pull cursor; (project_id, id) makes retried pushes idempotent.
CREATE TABLE events (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  id TEXT NOT NULL,
  project_id TEXT NOT NULL,
  entity_type TEXT NOT NULL,
  payload TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  received_at INTEGER NOT NULL,
  UNIQUE (project_id, id)
);
CREATE INDEX events_project_seq ON events (project_id, seq);

-- Latest version of each memory (last write wins), kept for /v1/sync/search.
CREATE TABLE memories (
  project_id TEXT NOT NULL,
  key TEXT NOT NULL,
  content TEXT NOT NULL,
  tags TEXT NOT NULL,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (project_id, key)
);

CREATE VIRTUAL TABLE memories_fts USING fts5(
  key, content, tags, content='memories', content_rowid='rowid', tokenize='porter unicode61'
);
CREATE TRIGGER memories_ai AFTER INSERT ON memories BEGIN
  INSERT INTO memories_fts (rowid, key, content, tags) VALUES (new.rowid, new.key, new.content, new.tags);
END;
CREATE TRIGGER memories_au AFTER UPDATE ON memories BEGIN
  INSERT INTO memories_fts (memories_fts, rowid, key, content, tags) VALUES ('delete', old.rowid, old.key, old.content, old.tags);
  INSERT INTO memories_fts (rowid, key, content, tags) VALUES (new.rowid, new.key, new.content, new.tags);
END;
CREATE TRIGGER memories_ad AFTER DELETE ON memories BEGIN
  INSERT INTO memories_fts (memories_fts, rowid, key, content, tags) VALUES ('delete', old.rowid, old.key, old.content, old.tags);
END;
