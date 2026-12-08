import { describe, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { MAX_PUSH_EVENTS, type SyncEvent } from "@agungkes/sieve-core";
import app from "@worker/index";
import { createTestEnv } from "./d1";
import { addKey } from "./helpers";

const MIGRATIONS = join(import.meta.dir, "../migrations");

let n = 0;
const chunksEvent = (source_id: string, chunks: Array<{ heading: string; content: string }>, label = source_id): SyncEvent => ({
  id: `evt-${++n}`,
  entity_type: "chunks",
  payload: { source_id, label, kind: "shared", chunks },
  created_at: 1000 + n,
});

async function request(env: ReturnType<typeof createTestEnv>, key: string, method: string, path: string, body?: unknown) {
  const res = await app.fetch(
    new Request(`https://sync.test${path}`, {
      method,
      headers: { authorization: `Bearer ${key}`, "content-type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    }),
    env,
  );
  return { status: res.status, body: (await res.json()) as any };
}

describe("shared chunks from push", () => {
  test("a chunks event fills shared tables once per source, and FTS finds it", async () => {
    const env = createTestEnv();
    const key = await addKey(env, "p");
    const first = chunksEvent("src_a", [
      { heading: "Intro", content: "alpha bravo" },
      { heading: "Usage", content: "charlie delta" },
    ]);
    const again = chunksEvent("src_a", [{ heading: "Other", content: "should not land" }], "renamed");
    expect((await request(env, key, "POST", "/v1/sync/push", { events: [first, again] })).status).toBe(200);
    expect((await request(env, key, "POST", "/v1/sync/push", { events: [chunksEvent("src_a", [{ heading: "", content: "x" }])] })).status).toBe(200);

    const sources = env.sqlite.query("SELECT source_id, label, chunk_count, bytes FROM shared_sources").all();
    expect(sources).toEqual([{ source_id: "src_a", label: "src_a", chunk_count: 2, bytes: 24 }]);
    const chunks = env.sqlite.query("SELECT ord, heading, content FROM shared_chunks ORDER BY ord").all();
    expect(chunks).toEqual([
      { ord: 0, heading: "Intro", content: "alpha bravo" },
      { ord: 1, heading: "Usage", content: "charlie delta" },
    ]);
    expect(env.sqlite.query("SELECT rowid FROM shared_chunks_porter WHERE shared_chunks_porter MATCH 'charlie'").all()).toHaveLength(1);
    expect(env.sqlite.query("SELECT rowid FROM shared_chunks_trigram WHERE shared_chunks_trigram MATCH 'arli'").all()).toHaveLength(1);
    // Every event is still logged so local daemons pull the same history as before.
    expect(env.sqlite.query("SELECT count(*) AS n FROM events").get()).toEqual({ n: 3 });
  });

  test("a full push of chunks events stays within D1's 50-query budget", async () => {
    const env = createTestEnv();
    const key = await addKey(env, "p");
    let queries = 0;
    const prepare = env.DB.prepare;
    env.DB.prepare = (sql) => (queries++, prepare(sql));
    const events = Array.from({ length: MAX_PUSH_EVENTS }, (_, i) => chunksEvent(`src_${i}`, [{ heading: "h", content: `body ${i}` }]));
    expect((await request(env, key, "POST", "/v1/sync/push", { events })).status).toBe(200);
    expect(queries).toBeLessThanOrEqual(41);
    expect(env.sqlite.query("SELECT count(*) AS n FROM shared_chunks").get()).toEqual({ n: MAX_PUSH_EVENTS });
  });
});

test("migration 0002 backfills shared tables from existing chunks events", () => {
  const db = new Database(":memory:");
  db.exec(readFileSync(join(MIGRATIONS, "0001_init.sql"), "utf8"));
  const insert = db.prepare(
    "INSERT INTO events (id, project_id, entity_type, payload, created_at, received_at) VALUES (?, ?, ?, ?, ?, 0)",
  );
  const payload = (source_id: string, label: string, contents: string[]) =>
    JSON.stringify({ source_id, label, kind: "shared", chunks: contents.map((content, i) => ({ heading: `h${i}`, content })) });
  insert.run("e1", "p", "chunks", payload("src_x", "first", ["one", "twö"]), 10);
  insert.run("e2", "p", "memory", JSON.stringify({ key: "k", content: "c", tags: [], updated_at: 1 }), 11);
  insert.run("e3", "p", "chunks", payload("src_x", "later copy", ["ignored"]), 12);
  insert.run("e4", "q", "chunks", payload("src_x", "other project", ["three"]), 13);

  db.exec(readFileSync(join(MIGRATIONS, "0002_shared_chunks.sql"), "utf8"));
  expect(db.query("SELECT project_id, source_id, label, chunk_count, bytes, created_at FROM shared_sources ORDER BY project_id").all()).toEqual([
    { project_id: "p", source_id: "src_x", label: "first", chunk_count: 2, bytes: 7, created_at: 10 },
    { project_id: "q", source_id: "src_x", label: "other project", chunk_count: 1, bytes: 5, created_at: 13 },
  ]);
  expect(db.query("SELECT project_id, ord, heading, content FROM shared_chunks ORDER BY project_id, ord").all()).toEqual([
    { project_id: "p", ord: 0, heading: "h0", content: "one" },
    { project_id: "p", ord: 1, heading: "h1", content: "twö" },
    { project_id: "q", ord: 0, heading: "h0", content: "three" },
  ]);
  expect(db.query("SELECT rowid FROM shared_chunks_porter WHERE shared_chunks_porter MATCH 'three'").all()).toHaveLength(1);
});
