import type { Database } from "./sqlite";
import { sha256 } from "../runtime";
import {
  byteLen,
  type Chunk,
  chunkMarkdown,
  formatHits,
  ftsQuery,
  fuseRanked,
  type Hit,
  makeSnippet,
  snippetTerms,
  trigramQuery,
} from "@agungkes/sieve-core";

export interface IndexResult {
  sourceId: string;
  label: string;
  chunks: number;
  bytes: number;
  /** True when identical content was already indexed; the existing source is returned. */
  reused: boolean;
}

/** Ids are content hashes, so a caller can name a source before it is indexed. */
export const sourceIdOf = (content: string): string => `src_${sha256(content).slice(0, 12)}`;

export function indexContent(db: Database, content: string, opts: { label: string; kind: string }): IndexResult {
  const sourceId = sourceIdOf(content);
  const existing = db
    .query<{ label: string; chunk_count: number; bytes: number }, [string]>(
      "SELECT label, chunk_count, bytes FROM sources WHERE id = ?",
    )
    .get(sourceId);
  if (existing) {
    return { sourceId, label: existing.label, chunks: existing.chunk_count, bytes: existing.bytes, reused: true };
  }
  const chunks = chunkMarkdown(content);
  const bytes = byteLen(content);
  writeSource(db, sourceId, opts, bytes, chunks);
  return { sourceId, label: opts.label, chunks: chunks.length, bytes, reused: false };
}

function writeSource(db: Database, id: string, opts: { label: string; kind: string }, bytes: number, chunks: Chunk[]) {
  db.transaction(() => {
    db.run("INSERT INTO sources (id, label, kind, bytes, chunk_count, created_at) VALUES (?, ?, ?, ?, ?, ?)", [
      id,
      opts.label,
      opts.kind,
      bytes,
      chunks.length,
      Date.now(),
    ]);
    const ins = db.prepare("INSERT INTO chunks (source_id, ord, heading, content) VALUES (?, ?, ?, ?)");
    chunks.forEach((c, i) => ins.run(id, i, c.heading, c.content));
  })();
}

/** Kind of a source whose chunks are still being written by indexContentInPieces. */
export const PENDING_KIND = "pending";

/**
 * indexContent for big content in the background: commits every `piece` chunks and calls `between` before each, so
 * other writers (hooks wait at most 250 ms for the lock) get in. The source has kind "pending" until the last piece
 * lands; a rerun after a kill starts that source over.
 */
export function indexContentInPieces(db: Database, content: string, opts: { label: string; kind: string }, between: () => void, piece = 64): void {
  const id = sourceIdOf(content);
  const kind = db.query<{ kind: string }, [string]>("SELECT kind FROM sources WHERE id = ?").get(id)?.kind;
  if (kind !== undefined && kind !== PENDING_KIND) return;
  const chunks = chunkMarkdown(content);
  db.transaction(() => {
    db.run("DELETE FROM chunks WHERE source_id = ?", [id]);
    db.run("DELETE FROM sources WHERE id = ?", [id]);
    db.run("INSERT INTO sources (id, label, kind, bytes, chunk_count, created_at) VALUES (?, ?, ?, ?, ?, ?)", [
      id,
      opts.label,
      PENDING_KIND,
      byteLen(content),
      chunks.length,
      Date.now(),
    ]);
  })();
  const ins = db.prepare("INSERT INTO chunks (source_id, ord, heading, content) VALUES (?, ?, ?, ?)");
  for (let i = 0; i < chunks.length; i += piece) {
    between();
    db.transaction(() => chunks.slice(i, i + piece).forEach((c, j) => ins.run(id, i + j, c.heading, c.content)))();
  }
  db.run("UPDATE sources SET kind = ? WHERE id = ?", [opts.kind, id]);
}

/** Re-chunks `content` under a fixed id, dropping the previous chunks (the delete trigger keeps FTS in sync). */
export function replaceSource(db: Database, id: string, content: string, opts: { label: string; kind: string }): void {
  const chunks = chunkMarkdown(content);
  db.transaction(() => {
    db.run("DELETE FROM chunks WHERE source_id = ?", [id]);
    db.run("DELETE FROM sources WHERE id = ?", [id]);
    writeSource(db, id, opts, byteLen(content), chunks);
  })();
}

/** Stores pre-chunked content (e.g. pulled from the cloud). Returns false if the id already exists. */
export function importSource(db: Database, id: string, opts: { label: string; kind: string }, chunks: Chunk[]): boolean {
  if (db.query("SELECT 1 FROM sources WHERE id = ?").get(id)) return false;
  writeSource(db, id, opts, chunks.reduce((n, c) => n + byteLen(c.content), 0), chunks);
  return true;
}

export function readSource(db: Database, id: string): { label: string; kind: string; chunks: Chunk[] } | null {
  const src = db.query<{ label: string; kind: string }, [string]>("SELECT label, kind FROM sources WHERE id = ?").get(id);
  if (!src) return null;
  const chunks = db
    .query<Chunk, [string]>("SELECT heading, content FROM chunks WHERE source_id = ? ORDER BY ord")
    .all(id);
  return { ...src, chunks };
}

interface Row {
  id: number;
  source_id: string;
  label: string;
  heading: string;
  content: string;
}

export function search(
  db: Database,
  query: string,
  opts: { sourceIds?: string[]; kinds?: string[]; limit?: number } = {},
): Array<Hit & { chunkId: number }> {
  const limit = opts.limit ?? 5;
  const candidates = Math.max(20, limit * 4);
  const placeholders = (n: number) => Array(n).fill("?").join(",");
  const sourceIds = opts.sourceIds ?? [];
  const kinds = opts.kinds ?? [];
  const ids = [...sourceIds, ...kinds];
  const filter =
    (sourceIds.length ? `AND c.source_id IN (${placeholders(sourceIds.length)}) ` : "") +
    (kinds.length ? `AND s.kind IN (${placeholders(kinds.length)})` : "");
  const select = "SELECT c.id, c.source_id, s.label, c.heading, c.content FROM";
  const join = "JOIN chunks c ON c.id = f.rowid JOIN sources s ON s.id = c.source_id";

  const ranked = (table: "chunks_porter" | "chunks_trigram", match: string | null): Row[] | null => {
    if (!match) return [];
    try {
      return db
        .query<Row, Array<string | number>>(
          `${select} ${table} f ${join} WHERE ${table} MATCH ? ${filter} ORDER BY bm25(${table}, 2.0, 1.0) LIMIT ?`,
        )
        .all(match, ...ids, candidates);
    } catch {
      return null;
    }
  };

  const porter = ranked("chunks_porter", ftsQuery(query));
  const trigram = ranked("chunks_trigram", trigramQuery(query));
  let results = fuseRanked([porter, trigram], (row) => row.id, limit);
  if (!results.length && query.trim()) {
    const pattern = `%${query.trim().replace(/[\\%_]/g, "\\$&")}%`;
    const rows = db
      .query<Row, Array<string | number>>(
        `${select} chunks c JOIN sources s ON s.id = c.source_id WHERE c.content LIKE ? ESCAPE '\\' ${filter} LIMIT ?`,
      )
      .all(pattern, ...ids, limit);
    results = rows.map((row) => ({ row, score: 0 }));
  }

  const terms = snippetTerms(query);
  return results.map(({ row, score }) => ({
    chunkId: row.id,
    sourceId: row.source_id,
    label: row.label,
    heading: row.heading,
    snippet: makeSnippet(row.content, terms),
    score,
  }));
}

/** Formatted hits for each query; a chunk already shown for an earlier query is replaced by the next best one. */
export function searchMany(db: Database, queries: string[], opts: { sourceIds?: string[]; limit?: number } = {}): string {
  const limit = opts.limit ?? 5;
  const seen = new Set<number>();
  return queries
    .map((q) => {
      const hits = search(db, q, { ...opts, limit: limit + seen.size });
      const fresh = hits.filter((h) => !seen.has(h.chunkId)).slice(0, limit);
      const repeated = hits.slice(0, limit).filter((h) => seen.has(h.chunkId)).length;
      for (const h of fresh) seen.add(h.chunkId);
      if (!fresh.length && repeated) return `## "${q}": only hits already shown above`;
      return formatHits(q, fresh) + (repeated ? `\n(${repeated} hits already shown above left out)` : "");
    })
    .join("\n\n");
}

/** Removes indexed sources (the delete trigger keeps FTS in sync). Memories are refused: they live in the memories table and sync. */
export function forgetSources(db: Database, ids: string[]): { removed: string[]; missing: string[]; memories: string[] } {
  const result = { removed: [] as string[], missing: [] as string[], memories: [] as string[] };
  db.transaction(() => {
    for (const id of ids) {
      const kind = db.query<{ kind: string }, [string]>("SELECT kind FROM sources WHERE id = ?").get(id)?.kind;
      if (kind === undefined) result.missing.push(id);
      else if (kind === "memory") result.memories.push(id);
      else {
        db.run("DELETE FROM chunks WHERE source_id = ?", [id]);
        db.run("DELETE FROM sources WHERE id = ?", [id]);
        result.removed.push(id);
      }
    }
  })();
  return result;
}

export { formatHits, type Hit, SNIPPET_BYTES } from "@agungkes/sieve-core";
