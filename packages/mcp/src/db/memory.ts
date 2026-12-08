import type { Database } from "bun:sqlite";
import { replaceSource, search } from "./fts";

export type Scope = "local" | "cloud";

export interface Memory {
  id: string;
  key: string;
  content: string;
  tags: string[];
  scope: Scope;
  updated_at: number;
}

interface MemoryRow extends Omit<Memory, "tags"> {
  tags: string;
}

/** Derived from the key so every machine syncing the same project agrees on the id. */
export const memoryId = (key: string): string =>
  `mem_${new Bun.CryptoHasher("sha256").update(key).digest("hex").slice(0, 16)}`;

const toMemory = (row: MemoryRow): Memory => ({ ...row, tags: JSON.parse(row.tags) as string[] });

/**
 * Inserts or replaces the memory for `input.key` and re-indexes it into the FTS tables.
 * With `ifNewer`, an existing memory with an equal or later `updated_at` wins (last write wins) and null is returned.
 */
export function upsertMemory(
  db: Database,
  input: { key: string; content: string; tags: string[]; scope: Scope; updated_at?: number },
  opts: { ifNewer?: boolean } = {},
): Memory | null {
  const memory: Memory = { ...input, id: memoryId(input.key), updated_at: input.updated_at ?? Date.now() };
  return db.transaction(() => {
    if (opts.ifNewer) {
      const current = db
        .query<{ updated_at: number }, [string]>("SELECT updated_at FROM memories WHERE key = ?")
        .get(memory.key);
      if (current && current.updated_at >= memory.updated_at) return null;
    }
    db.run(
      `INSERT INTO memories (id, key, content, tags, scope, updated_at) VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT(key) DO UPDATE SET content = excluded.content, tags = excluded.tags,
         scope = excluded.scope, updated_at = excluded.updated_at`,
      [memory.id, memory.key, memory.content, JSON.stringify(memory.tags), memory.scope, memory.updated_at],
    );
    const tagLine = memory.tags.length ? `tags: ${memory.tags.join(", ")}\n\n` : "";
    replaceSource(db, memory.id, `# ${memory.key}\n\n${tagLine}${memory.content}`, {
      label: `memory: ${memory.key}`,
      kind: "memory",
    });
    return memory;
  })();
}

/** FTS-ranked memories for `query`, or the most recently updated ones when the query is empty. */
export function recallMemories(db: Database, query: string | undefined, limit: number): Memory[] {
  if (!query?.trim()) {
    return db
      .query<MemoryRow, [number]>("SELECT * FROM memories ORDER BY updated_at DESC LIMIT ?")
      .all(limit)
      .map(toMemory);
  }
  const ids = [...new Set(search(db, query, { kinds: ["memory"], limit: limit * 3 }).map((h) => h.sourceId))].slice(
    0,
    limit,
  );
  if (!ids.length) return [];
  const rows = db
    .query<MemoryRow, string[]>(`SELECT * FROM memories WHERE id IN (${ids.map(() => "?").join(",")})`)
    .all(...ids);
  return rows.map(toMemory).sort((a, b) => ids.indexOf(a.id) - ids.indexOf(b.id));
}
