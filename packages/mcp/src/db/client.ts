import { Database } from "./sqlite";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";

const SCHEMA = `
CREATE TABLE IF NOT EXISTS sources (
  id TEXT PRIMARY KEY,
  label TEXT NOT NULL,
  kind TEXT NOT NULL,
  bytes INTEGER NOT NULL,
  chunk_count INTEGER NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS chunks (
  id INTEGER PRIMARY KEY,
  source_id TEXT NOT NULL REFERENCES sources(id),
  ord INTEGER NOT NULL,
  heading TEXT NOT NULL,
  content TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS chunks_source ON chunks(source_id);
CREATE VIRTUAL TABLE IF NOT EXISTS chunks_porter USING fts5(
  heading, content, content='chunks', content_rowid='id', tokenize='porter unicode61'
);
CREATE VIRTUAL TABLE IF NOT EXISTS chunks_trigram USING fts5(
  heading, content, content='chunks', content_rowid='id', tokenize='trigram'
);
CREATE TRIGGER IF NOT EXISTS chunks_ai AFTER INSERT ON chunks BEGIN
  INSERT INTO chunks_porter(rowid, heading, content) VALUES (new.id, new.heading, new.content);
  INSERT INTO chunks_trigram(rowid, heading, content) VALUES (new.id, new.heading, new.content);
END;
CREATE TRIGGER IF NOT EXISTS chunks_ad AFTER DELETE ON chunks BEGIN
  INSERT INTO chunks_porter(chunks_porter, rowid, heading, content) VALUES ('delete', old.id, old.heading, old.content);
  INSERT INTO chunks_trigram(chunks_trigram, rowid, heading, content) VALUES ('delete', old.id, old.heading, old.content);
END;
CREATE TABLE IF NOT EXISTS metrics (
  key TEXT PRIMARY KEY,
  value INTEGER NOT NULL DEFAULT 0
);
-- The same counters per UTC day, for the cloud usage report.
CREATE TABLE IF NOT EXISTS metrics_daily (
  day TEXT NOT NULL,
  key TEXT NOT NULL,
  value INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (day, key)
);
-- A memory's id doubles as its sources.id, so its text lives in the same FTS tables as indexed output.
CREATE TABLE IF NOT EXISTS memories (
  id TEXT PRIMARY KEY,
  key TEXT UNIQUE NOT NULL,
  content TEXT NOT NULL,
  tags TEXT NOT NULL DEFAULT '[]',
  scope TEXT NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS memories_updated ON memories(updated_at);
CREATE TABLE IF NOT EXISTS sync_outbox (
  id TEXT PRIMARY KEY,
  entity_type TEXT NOT NULL,
  payload TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending',
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS sync_outbox_status ON sync_outbox(status, created_at);
-- Automatic session journal (hooks and the server's own tool calls); see src/session/.
CREATE TABLE IF NOT EXISTS session_events (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  session_id TEXT NOT NULL,
  root TEXT NOT NULL,
  agent TEXT NOT NULL,
  kind TEXT NOT NULL,
  tool TEXT NOT NULL DEFAULT '',
  key TEXT NOT NULL DEFAULT '',
  path TEXT,
  ok INTEGER NOT NULL DEFAULT 1,
  exit_code INTEGER,
  body TEXT NOT NULL DEFAULT '',
  source_id TEXT,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS session_events_session ON session_events(session_id, seq);
CREATE INDEX IF NOT EXISTS session_events_root ON session_events(root, seq);
CREATE INDEX IF NOT EXISTS session_events_created ON session_events(created_at);
-- The PreToolUse steer looks up the last run of a command on every shell call; without this it scans the journal.
CREATE INDEX IF NOT EXISTS session_events_kind_key ON session_events(kind, key);
CREATE TABLE IF NOT EXISTS sync_state (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
`;

export function openDb(path: string): Database {
  if (path !== ":memory:") mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  const db = new Database(path);
  db.exec("PRAGMA journal_mode = WAL;");
  db.exec("PRAGMA busy_timeout = 5000;");
  db.exec(SCHEMA);
  return db;
}

export const utcDay = (ms = Date.now()) => new Date(ms).toISOString().slice(0, 10);

function addMetrics(db: Database, values: Record<string, number>): void {
  const total = db.prepare(
    "INSERT INTO metrics (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = value + excluded.value",
  );
  const daily = db.prepare(
    "INSERT INTO metrics_daily (day, key, value) VALUES (?, ?, ?) ON CONFLICT(day, key) DO UPDATE SET value = value + excluded.value",
  );
  const day = utcDay();
  db.transaction(() => {
    for (const [key, value] of Object.entries(values)) {
      total.run(key, value);
      daily.run(day, key, value);
    }
  })();
}

/** `raw` is what a tool produced, `sent` is what actually went back to the model. Counts one tool call. */
export function recordSavings(db: Database, raw: number, sent: number): void {
  addMetrics(db, { raw_bytes_intercepted: raw, bytes_sent_to_context: sent, tool_calls: 1 });
}

/** Code mode: what sdk calls handed to a script versus what the script printed (only runs that used the sdk). */
export function recordSandbox(db: Database, processed: number, printed: number): void {
  addMetrics(db, { sandbox_bytes_processed: processed, sandbox_bytes_printed: printed });
}

export interface Stats {
  raw: number;
  sent: number;
  sandboxProcessed: number;
  sandboxPrinted: number;
  sources: number;
  chunks: number;
}

export function getStats(db: Database): Stats {
  const metric = (key: string) =>
    db.query<{ value: number }, [string]>("SELECT value FROM metrics WHERE key = ?").get(key)?.value ?? 0;
  const count = (table: string) => db.query<{ n: number }, []>(`SELECT count(*) AS n FROM ${table}`).get()?.n ?? 0;
  return {
    raw: metric("raw_bytes_intercepted"),
    sent: metric("bytes_sent_to_context"),
    sandboxProcessed: metric("sandbox_bytes_processed"),
    sandboxPrinted: metric("sandbox_bytes_printed"),
    sources: count("sources"),
    chunks: count("chunks"),
  };
}
