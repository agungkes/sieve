import type { Database } from "bun:sqlite";
import {
  byteLen,
  type Chunk,
  chunkMarkdown,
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

export function indexContent(db: Database, content: string, opts: { label: string; kind: string }): IndexResult {
  const sourceId = `src_${new Bun.CryptoHasher("sha256").update(content).digest("hex").slice(0, 12)}`;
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
): Hit[] {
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
    sourceId: row.source_id,
    label: row.label,
    heading: row.heading,
    snippet: makeSnippet(row.content, terms),
    score,
  }));
}

export { formatHits, type Hit, SNIPPET_BYTES } from "@agungkes/sieve-core";
