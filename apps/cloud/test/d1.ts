import { Database, type SQLQueryBindings } from "bun:sqlite";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { Db, Statement } from "@worker/db/d1";
import type { Env } from "@worker/env";

const MIGRATIONS = join(import.meta.dir, "../migrations");
const WRITE = /^\s*(insert|update|delete|replace)\b/i;

type D1Result = { results: unknown[]; success: true; meta: { changes: number; last_row_id: number } };

/** Mirrors D1's statement API closely enough for better-auth's D1 dialect (it reads `meta` and calls `exec`). */
class SqliteStatement implements Statement {
  constructor(
    private readonly db: Database,
    private readonly sql: string,
    private readonly params: SQLQueryBindings[] = [],
  ) {}
  bind(...values: unknown[]): Statement {
    // D1 binds booleans as 1/0 and rejects undefined; bun:sqlite needs the same normalisation.
    const params = values.map((v) => (typeof v === "boolean" ? Number(v) : v === undefined ? null : v)) as SQLQueryBindings[];
    return new SqliteStatement(this.db, this.sql, params);
  }
  async first<T>(): Promise<T | null> {
    return (this.db.query(this.sql).get(...this.params) as T | null) ?? null;
  }
  async all<T>(): Promise<{ results: T[] }> {
    return this.exec() as { results: T[] };
  }
  async run(): Promise<unknown> {
    return this.exec();
  }
  exec(): D1Result {
    const stmt = this.db.query(this.sql);
    if (!stmt.columnNames.length) {
      const r = stmt.run(...this.params);
      return { results: [], success: true, meta: { changes: r.changes, last_row_id: Number(r.lastInsertRowid) } };
    }
    const results = stmt.all(...this.params);
    const meta = WRITE.test(this.sql)
      ? (this.db.query("SELECT changes() AS changes, last_insert_rowid() AS last_row_id").get() as D1Result["meta"])
      : { changes: 0, last_row_id: 0 };
    return { results, success: true, meta };
  }
}

export type TestEnv = Env & { sqlite: Database };

/** In-memory D1 stand-in with the real migrations applied. */
export function createTestEnv(vars: Partial<Omit<Env, "DB">> = {}): TestEnv {
  const sqlite = new Database(":memory:");
  sqlite.exec("PRAGMA foreign_keys = ON"); // D1 enforces foreign keys; bun:sqlite does not by default.
  for (const file of readdirSync(MIGRATIONS).sort()) sqlite.exec(readFileSync(join(MIGRATIONS, file), "utf8"));
  const DB = {
    prepare: (sql: string) => new SqliteStatement(sqlite, sql),
    batch: async (statements: Statement[]) => sqlite.transaction(() => statements.map((s) => (s as SqliteStatement).exec()))(),
    exec: async (sql: string) => sqlite.exec(sql),
  } satisfies Db & { exec(sql: string): unknown };
  return {
    DB,
    sqlite,
    BETTER_AUTH_SECRET: "test-secret-0123456789abcdef0123456789abcdef",
    BETTER_AUTH_URL: "https://sync.test",
    ALLOW_SIGNUP: "true",
    ...vars,
  };
}
