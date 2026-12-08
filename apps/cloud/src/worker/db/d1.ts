/**
 * The subset of Cloudflare's D1 API this worker uses. Declared here so the worker typechecks without
 * workers-types and tests can back it with bun:sqlite (see test/d1.ts).
 */
export interface Statement {
  bind(...values: unknown[]): Statement;
  first<T = Record<string, unknown>>(): Promise<T | null>;
  all<T = Record<string, unknown>>(): Promise<{ results: T[] }>;
  run(): Promise<unknown>;
}

export interface Db {
  prepare(sql: string): Statement;
  /** Runs all statements in one transaction. */
  batch(statements: Statement[]): Promise<unknown[]>;
}
