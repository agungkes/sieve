import {
  byteLen,
  type ChunksPayload,
  ftsQuery,
  fuseRanked,
  type Hit,
  MAX_EVENT_PAYLOAD_BYTES,
  makeSnippet,
  type MemoryPayload,
  parsePayload,
  type ReportData,
  snippetTerms,
  type SyncEvent,
  trigramQuery,
} from "@agungkes/sieve-core";
import { HTTPException } from "hono/http-exception";
import type { Db, Statement } from "./d1";

/**
 * Builds the D1 batch for a push: one events insert for the whole push, one statement per event
 * (memory upsert or shared chunk rows), one shared_sources insert. 20 events cost 22 statements.
 */
export function eventStatements(
  db: Db,
  projectId: string,
  events: SyncEvent[],
  authorId: string | null,
  now = Date.now(),
): Statement[] {
  const rows: Array<[string, string, string, number]> = [];
  const perEvent: Statement[] = [];
  const sources: Array<[string, string, string | null, number, number, number]> = [];
  const seen = new Set<string>();
  for (const event of events) {
    if (byteLen(JSON.stringify(event.payload)) > MAX_EVENT_PAYLOAD_BYTES) {
      throw new HTTPException(413, { message: `event ${event.id}: payload over ${MAX_EVENT_PAYLOAD_BYTES} bytes` });
    }
    const valid = parsePayload(event);
    if (!valid.success) throw new HTTPException(400, { message: `event ${event.id}: invalid ${event.entity_type} payload` });
    rows.push([event.id, event.entity_type, JSON.stringify(valid.data), event.created_at]);
    if (event.entity_type === "memory") {
      const m = valid.data as MemoryPayload;
      perEvent.push(
        db
          .prepare(
            `INSERT INTO memories (project_id, key, content, tags, updated_at, updated_by) VALUES (?, ?, ?, ?, ?, ?)
             ON CONFLICT (project_id, key) DO UPDATE SET content = excluded.content, tags = excluded.tags,
               updated_at = excluded.updated_at, updated_by = excluded.updated_by
             WHERE excluded.updated_at > memories.updated_at`,
          )
          .bind(projectId, m.key, m.content, JSON.stringify(m.tags), m.updated_at, authorId),
      );
      continue;
    }
    const c = valid.data as ChunksPayload;
    if (seen.has(c.source_id)) continue;
    seen.add(c.source_id);
    const bytes = c.chunks.reduce((n, chunk) => n + byteLen(chunk.content), 0);
    sources.push([c.source_id, c.label, c.kind ?? null, c.chunks.length, bytes, event.created_at]);
    // Runs before the shared_sources insert below, so an already-known source keeps its first copy.
    perEvent.push(
      db
        .prepare(
          `INSERT INTO shared_chunks (project_id, source_id, ord, heading, content)
           SELECT ?1, ?2, key, value ->> '$.heading', value ->> '$.content' FROM json_each(?3)
           WHERE NOT EXISTS (SELECT 1 FROM shared_sources WHERE project_id = ?1 AND source_id = ?2)
           ORDER BY key`,
        )
        .bind(projectId, c.source_id, JSON.stringify(c.chunks)),
    );
  }
  const statements = [
    db
      .prepare(
        `INSERT OR IGNORE INTO events (id, project_id, entity_type, payload, created_at, received_at, author_id)
         SELECT value ->> 0, ?1, value ->> 1, value ->> 2, value ->> 3, ?2, ?4 FROM json_each(?3) ORDER BY key`,
      )
      .bind(projectId, now, JSON.stringify(rows), authorId),
    ...perEvent,
  ];
  if (sources.length) {
    statements.push(
      db
        .prepare(
          `INSERT OR IGNORE INTO shared_sources (project_id, source_id, label, kind, chunk_count, bytes, created_at, created_by)
           SELECT ?1, value ->> 0, value ->> 1, value ->> 2, value ->> 3, value ->> 4, value ->> 5, ?3 FROM json_each(?2)`,
        )
        .bind(projectId, JSON.stringify(sources), authorId),
    );
  }
  return statements;
}

export async function writeEvents(db: Db, projectId: string, events: SyncEvent[], authorId: string | null): Promise<void> {
  await db.batch(eventStatements(db, projectId, events, authorId));
}

export interface MemoryRow {
  key: string;
  content: string;
  tags: string[];
  updated_at: number;
  /** Display name of the user who wrote the current version; null for legacy keys. */
  author: string | null;
  rank: number;
}

const AUTHOR = (col: string) => `(SELECT name FROM "user" WHERE id = ${col}) AS author`;

const likePattern = (q: string) => `%${q.replace(/[\\%_]/g, "\\$&")}%`;

const toMemory = (r: Omit<MemoryRow, "tags"> & { tags: string }): MemoryRow => ({ ...r, tags: JSON.parse(r.tags) });

/** FTS (porter) over memories, LIKE on key and content when FTS finds nothing. No query lists the newest. */
export async function findMemories(db: Db, projectId: string, query: string | undefined, limit: number) {
  type Row = Omit<MemoryRow, "tags"> & { tags: string };
  if (!query) {
    const { results } = await db
      .prepare(
        `SELECT key, content, tags, updated_at, ${AUTHOR("updated_by")}, 0 AS rank FROM memories
         WHERE project_id = ? ORDER BY updated_at DESC LIMIT ?`,
      )
      .bind(projectId, limit)
      .all<Row>();
    return results.map(toMemory);
  }
  let rows: Row[] = [];
  const match = ftsQuery(query);
  if (match) {
    try {
      rows = (
        await db
          .prepare(
            `SELECT m.key, m.content, m.tags, m.updated_at, ${AUTHOR("m.updated_by")}, bm25(memories_fts) AS rank
             FROM memories_fts JOIN memories m ON m.rowid = memories_fts.rowid
             WHERE memories_fts MATCH ? AND m.project_id = ? ORDER BY rank LIMIT ?`,
          )
          .bind(match, projectId, limit)
          .all<Row>()
      ).results;
    } catch {
      rows = [];
    }
  }
  if (!rows.length) {
    rows = (
      await db
        .prepare(
          `SELECT key, content, tags, updated_at, ${AUTHOR("updated_by")}, 0 AS rank FROM memories
           WHERE project_id = ?1 AND (content LIKE ?2 ESCAPE '\\' OR key LIKE ?2 ESCAPE '\\')
           ORDER BY updated_at DESC LIMIT ?3`,
        )
        .bind(projectId, likePattern(query), limit)
        .all<Row>()
    ).results;
  }
  return rows.map(toMemory);
}

type SearchRow = { id: string; source_id: string; label: string; heading: string; content: string };

/**
 * Shared chunks (porter + trigram) and memories fused with RRF, like the local index. With `sourceId`
 * only that source is searched. Costs at most 4 statements per query.
 */
export async function searchShared(
  db: Db,
  projectId: string,
  query: string,
  opts: { sourceId?: string; limit: number },
): Promise<Hit[]> {
  const candidates = Math.max(20, opts.limit * 4);
  const sourceFilter = opts.sourceId ? "AND c.source_id = ?4" : "";
  const params = (match: string) => [match, projectId, candidates, ...(opts.sourceId ? [opts.sourceId] : [])];
  const join = "JOIN shared_sources s ON s.project_id = c.project_id AND s.source_id = c.source_id";
  const run = async (sql: string, args: unknown[]): Promise<SearchRow[] | null> => {
    try {
      return (await db.prepare(sql).bind(...args).all<SearchRow>()).results;
    } catch {
      return null;
    }
  };
  // shortcut: FTS matches across all projects before the project filter; partition per project if one project gets huge.
  const chunks = (table: "shared_chunks_porter" | "shared_chunks_trigram", match: string | null) =>
    match
      ? run(
          `SELECT 'c' || c.id AS id, c.source_id, s.label, c.heading, c.content
           FROM ${table} f JOIN shared_chunks c ON c.id = f.rowid ${join}
           WHERE ${table} MATCH ?1 AND c.project_id = ?2 ${sourceFilter}
           ORDER BY bm25(${table}, 2.0, 1.0) LIMIT ?3`,
          params(match),
        )
      : Promise.resolve([]);
  const memoryMatch = opts.sourceId ? null : ftsQuery(query);
  const memories = memoryMatch
    ? run(
        `SELECT 'm' || m.key AS id, 'memory' AS source_id, m.key AS label, '' AS heading, m.content
         FROM memories_fts JOIN memories m ON m.rowid = memories_fts.rowid
         WHERE memories_fts MATCH ?1 AND m.project_id = ?2 ORDER BY bm25(memories_fts) LIMIT ?3`,
        [memoryMatch, projectId, candidates],
      )
    : Promise.resolve([]);

  const lists = await Promise.all([chunks("shared_chunks_porter", ftsQuery(query)), chunks("shared_chunks_trigram", trigramQuery(query)), memories]);
  let results = fuseRanked(lists, (row) => row.id, opts.limit);
  if (!results.length && query.trim()) {
    const memoryLike = opts.sourceId
      ? ""
      : `UNION ALL SELECT 'm' || key, 'memory', key, '', content FROM memories
         WHERE project_id = ?1 AND (content LIKE ?2 ESCAPE '\\' OR key LIKE ?2 ESCAPE '\\')`;
    const rows = await run(
      `SELECT 'c' || c.id AS id, c.source_id, s.label, c.heading, c.content FROM shared_chunks c ${join}
       WHERE c.project_id = ?1 AND c.content LIKE ?2 ESCAPE '\\' ${sourceFilter}
       ${memoryLike} LIMIT ?3`,
      [projectId, likePattern(query.trim()), opts.limit, ...(opts.sourceId ? [opts.sourceId] : [])],
    );
    results = (rows ?? []).map((row) => ({ row, score: 0 }));
  }
  const terms = snippetTerms(query);
  return results.map(({ row, score }) => ({
    sourceId: row.source_id,
    label: row.label,
    heading: row.heading,
    snippet: makeSnippet(row.content, terms),
    score,
  }));
}

export interface Stats {
  memories: number;
  sources: number;
  chunks: number;
  events: number;
}

export async function projectStats(db: Db, projectId: string): Promise<Stats> {
  const row = await db
    .prepare(
      `SELECT (SELECT count(*) FROM memories WHERE project_id = ?1) AS memories,
              (SELECT count(*) FROM shared_sources WHERE project_id = ?1) AS sources,
              (SELECT count(*) FROM shared_chunks WHERE project_id = ?1) AS chunks,
              (SELECT count(*) FROM events WHERE project_id = ?1) AS events`,
    )
    .bind(projectId)
    .first<Stats>();
  return row!;
}

export interface SourceRow {
  source_id: string;
  label: string;
  kind: string | null;
  chunk_count: number;
  bytes: number;
  created_at: number;
  author: string | null;
}

const SOURCE_COLUMNS = `source_id, label, kind, chunk_count, bytes, created_at, ${AUTHOR("created_by")}`;

// shortcut: newest 200 only, add cursor paging once a project shares more sources than that.
export async function listSources(db: Db, projectId: string): Promise<SourceRow[]> {
  const { results } = await db
    .prepare(`SELECT ${SOURCE_COLUMNS} FROM shared_sources WHERE project_id = ? ORDER BY created_at DESC LIMIT 200`)
    .bind(projectId)
    .all<SourceRow>();
  return results;
}

export async function getSource(db: Db, projectId: string, sourceId: string) {
  const source = await db
    .prepare(`SELECT ${SOURCE_COLUMNS} FROM shared_sources WHERE project_id = ? AND source_id = ?`)
    .bind(projectId, sourceId)
    .first<SourceRow>();
  if (!source) return null;
  const { results } = await db
    .prepare("SELECT ord, heading, content FROM shared_chunks WHERE project_id = ? AND source_id = ? ORDER BY ord")
    .bind(projectId, sourceId)
    .all<{ ord: number; heading: string; content: string }>();
  return { source, chunks: results };
}

/**
 * Deletes a project with its data and keys. Members and invitations go through foreign keys, and the FTS triggers
 * clean the shared-chunk indexes.
 */
export async function deleteProject(db: Db, projectId: string): Promise<void> {
  const tables = ["api_keys", "events", "memories", "shared_chunks", "shared_sources", "usage_daily", "sessions", "project_repos"];
  await db.batch([
    ...tables.map((t) => db.prepare(`DELETE FROM ${t} WHERE project_id = ?`).bind(projectId)),
    db.prepare("DELETE FROM projects WHERE id = ?").bind(projectId),
  ]);
}

const SESSION_RETENTION_MS = 365 * 86_400_000;

/**
 * Stores one usage/session report in one batch (3 statements): rows arrive as one JSON parameter each, which keeps
 * a full report under D1's 100-parameter limit. Re-sent days and sessions replace the stored ones.
 */
export async function writeReport(db: Db, projectId: string, userId: string, report: ReportData): Promise<void> {
  const now = Date.now();
  await db.batch([
    db
      .prepare(
        `INSERT INTO usage_daily (project_id, user_id, machine_id, day, output_raw, output_sent, sdk_read, sdk_printed, calls, updated_at)
         SELECT ?1, ?2, ?3, j.value->>'day', j.value->>'output_raw', j.value->>'output_sent', j.value->>'sdk_read',
                j.value->>'sdk_printed', j.value->>'calls', ?4
         FROM json_each(?5) j WHERE true
         ON CONFLICT (project_id, user_id, machine_id, day) DO UPDATE SET
           output_raw = excluded.output_raw, output_sent = excluded.output_sent, sdk_read = excluded.sdk_read,
           sdk_printed = excluded.sdk_printed, calls = excluded.calls, updated_at = excluded.updated_at`,
      )
      .bind(projectId, userId, report.machine_id, now, JSON.stringify(report.usage)),
    db
      .prepare(
        `INSERT INTO sessions (project_id, user_id, id, machine_id, agent, started_at, ended_at, events, digest, received_at)
         SELECT ?1, ?2, j.value->>'id', ?3, j.value->>'agent', j.value->>'started_at', j.value->>'ended_at',
                j.value->>'events', j.value->>'digest', ?4
         FROM json_each(?5) j WHERE true
         ON CONFLICT (project_id, user_id, id) DO UPDATE SET
           machine_id = excluded.machine_id, agent = excluded.agent, started_at = min(sessions.started_at, excluded.started_at),
           ended_at = excluded.ended_at, events = excluded.events, digest = excluded.digest, received_at = excluded.received_at`,
      )
      .bind(projectId, userId, report.machine_id, now, JSON.stringify(report.sessions)),
    db.prepare("DELETE FROM sessions WHERE project_id = ? AND user_id = ? AND ended_at < ?").bind(projectId, userId, now - SESSION_RETENTION_MS),
  ]);
}
