import { createRequire } from "node:module";
import type { DatabaseSync as DatabaseSyncType, SQLInputValue, StatementSync } from "node:sqlite";

// Node 24 prints "SQLite is an experimental feature" on load, which would land in every hook's stderr.
const { DatabaseSync } = (() => {
  const emit = process.emitWarning;
  process.emitWarning = ((warning: string | Error, ...rest: unknown[]) => {
    if (!String(warning instanceof Error ? warning.message : warning).includes("SQLite")) (emit as (...a: unknown[]) => void).call(process, warning, ...rest);
  }) as typeof process.emitWarning;
  try {
    return createRequire(import.meta.url)("node:sqlite") as typeof import("node:sqlite");
  } finally {
    process.emitWarning = emit;
  }
})();

/**
 * The slice of bun:sqlite's API sieve uses, on node:sqlite, which both Node (24+) and Bun ship with FTS5.
 * Statements bind positional parameters only.
 */
export class Statement<Row = unknown> {
  constructor(private readonly stmt: StatementSync) {}
  all(...params: SQLInputValue[]): Row[] {
    return this.stmt.all(...params) as Row[];
  }
  /** null when there is no row, like bun:sqlite. */
  get(...params: SQLInputValue[]): Row | null {
    return (this.stmt.get(...params) as Row | undefined) ?? null;
  }
  run(...params: SQLInputValue[]): { changes: number; lastInsertRowid: number } {
    const result = this.stmt.run(...params);
    return { changes: Number(result.changes), lastInsertRowid: Number(result.lastInsertRowid) };
  }
}

export class Database {
  private readonly db: DatabaseSyncType;
  private readonly cache = new Map<string, Statement<unknown>>();
  private depth = 0;

  constructor(path: string, opts: { readonly?: boolean } = {}) {
    this.db = new DatabaseSync(path, { readOnly: opts.readonly ?? false });
  }

  exec(sql: string): void {
    this.db.exec(sql);
  }

  prepare<Row = unknown>(sql: string): Statement<Row> {
    return new Statement<Row>(this.db.prepare(sql));
  }

  /** A prepared statement cached per SQL text. The second type parameter is accepted for bun:sqlite parity and unused. */
  query<Row = unknown, _Params = unknown>(sql: string): Statement<Row> {
    let stmt = this.cache.get(sql);
    if (!stmt) {
      stmt = this.prepare<unknown>(sql);
      this.cache.set(sql, stmt);
    }
    return stmt as Statement<Row>;
  }

  /** Takes the bindings spread or as one array, like bun:sqlite. */
  run(sql: string, ...params: SQLInputValue[] | [SQLInputValue[]]): { changes: number; lastInsertRowid: number } {
    const args = params.length === 1 && Array.isArray(params[0]) ? params[0] : (params as SQLInputValue[]);
    return this.query(sql).run(...args);
  }

  /** Wraps fn in BEGIN/COMMIT; nested calls use savepoints. Like bun:sqlite, returns a function to call. */
  transaction<Args extends unknown[], R>(fn: (...args: Args) => R): (...args: Args) => R {
    return (...args: Args): R => {
      const savepoint = this.db.isTransaction ? `sieve_${this.depth}` : null;
      this.db.exec(savepoint ? `SAVEPOINT ${savepoint}` : "BEGIN");
      this.depth++;
      try {
        const result = fn(...args);
        this.depth--;
        this.db.exec(savepoint ? `RELEASE ${savepoint}` : "COMMIT");
        return result;
      } catch (error) {
        this.depth--;
        this.db.exec(savepoint ? `ROLLBACK TO ${savepoint}; RELEASE ${savepoint}` : "ROLLBACK");
        throw error;
      }
    };
  }

  close(): void {
    this.cache.clear();
    this.db.close();
  }
}
