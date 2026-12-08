-- Shared sources pushed as `chunks` events, searchable server-side (remote MCP and the console).
CREATE TABLE shared_sources (
  project_id TEXT NOT NULL,
  source_id TEXT NOT NULL,
  label TEXT NOT NULL,
  kind TEXT,
  chunk_count INTEGER NOT NULL,
  bytes INTEGER NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (project_id, source_id)
);

CREATE TABLE shared_chunks (
  id INTEGER PRIMARY KEY,
  project_id TEXT NOT NULL,
  source_id TEXT NOT NULL,
  ord INTEGER NOT NULL,
  heading TEXT NOT NULL,
  content TEXT NOT NULL
);
CREATE INDEX shared_chunks_source ON shared_chunks (project_id, source_id);

-- Porter for concepts, trigram for exact symbols and paths; same pair as the local index.
CREATE VIRTUAL TABLE shared_chunks_porter USING fts5(
  heading, content, content='shared_chunks', content_rowid='id', tokenize='porter unicode61'
);
CREATE VIRTUAL TABLE shared_chunks_trigram USING fts5(
  heading, content, content='shared_chunks', content_rowid='id', tokenize='trigram'
);
CREATE TRIGGER shared_chunks_ai AFTER INSERT ON shared_chunks BEGIN
  INSERT INTO shared_chunks_porter (rowid, heading, content) VALUES (new.id, new.heading, new.content);
  INSERT INTO shared_chunks_trigram (rowid, heading, content) VALUES (new.id, new.heading, new.content);
END;
CREATE TRIGGER shared_chunks_ad AFTER DELETE ON shared_chunks BEGIN
  INSERT INTO shared_chunks_porter (shared_chunks_porter, rowid, heading, content) VALUES ('delete', old.id, old.heading, old.content);
  INSERT INTO shared_chunks_trigram (shared_chunks_trigram, rowid, heading, content) VALUES ('delete', old.id, old.heading, old.content);
END;

-- Backfill from the event log: the first chunks event per (project, source) wins, matching push.
INSERT INTO shared_sources (project_id, source_id, label, kind, chunk_count, bytes, created_at)
SELECT e.project_id, e.payload ->> '$.source_id', e.payload ->> '$.label', e.payload ->> '$.kind',
  json_array_length(e.payload, '$.chunks'),
  (SELECT coalesce(sum(length(CAST(c.value ->> '$.content' AS BLOB))), 0) FROM json_each(e.payload, '$.chunks') c),
  e.created_at
FROM events e
WHERE e.seq IN (SELECT min(seq) FROM events WHERE entity_type = 'chunks' GROUP BY project_id, payload ->> '$.source_id');

INSERT INTO shared_chunks (project_id, source_id, ord, heading, content)
SELECT e.project_id, e.payload ->> '$.source_id', c.key, c.value ->> '$.heading', c.value ->> '$.content'
FROM events e, json_each(e.payload, '$.chunks') c
WHERE e.seq IN (SELECT min(seq) FROM events WHERE entity_type = 'chunks' GROUP BY project_id, payload ->> '$.source_id')
ORDER BY e.seq, c.key;
