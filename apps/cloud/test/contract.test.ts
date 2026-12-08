import { expect, test } from "bun:test";
import { openDb } from "@agungkes/sieve/src/db/client";
import { recallMemories, upsertMemory } from "@agungkes/sieve/src/db/memory";
import { createCloudAdapter } from "@agungkes/sieve/src/sync/adapter";
import { createSyncWorker, memoryEvent } from "@agungkes/sieve/src/sync/worker";
import worker from "@worker/index";
import { createTestEnv } from "./d1";
import { addKey } from "./helpers";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// The report writes ~/.sieve/machine-id; keep it out of the real home.
process.env.SIEVE_HOME = mkdtempSync(join(tmpdir(), "sieve-home-"));

test("two sieve instances sync memories through the real worker", async () => {
  const env = createTestEnv();
  const server = Bun.serve({ port: 0, fetch: (req) => worker.fetch(req, env) });
  const key = await addKey(env, "team");
  const machine = () => {
    const db = openDb(":memory:");
    const adapter = createCloudAdapter({ SIEVE_CLOUD_URL: server.url.href, SIEVE_API_KEY: key })!;
    return { db, adapter, sync: createSyncWorker(db, adapter) };
  };

  try {
    const laptop = machine();
    const desktop = machine();

    const note = upsertMemory(laptop.db, { key: "deploy", content: "staging deploys from release/*", tags: [], scope: "cloud" })!;
    laptop.sync.enqueue("memory", memoryEvent(note));
    await laptop.sync.flush();
    expect(laptop.sync.status()).toMatchObject({ connected: true, pending: 0 });

    expect(await desktop.sync.pull(3000)).toBe(1);
    expect(recallMemories(desktop.db, "staging", 5)[0]).toMatchObject({ key: "deploy", scope: "cloud" });
    expect((await desktop.adapter.search("release", 5))[0]?.key).toBe("deploy");

    const wrongProject = createCloudAdapter({ SIEVE_CLOUD_URL: server.url.href, SIEVE_API_KEY: key, SIEVE_PROJECT_ID: "other" })!;
    await expect(wrongProject.pull()).rejects.toThrow(/403/);
  } finally {
    server.stop(true);
  }
});

test("a local server reports daily usage and session digests, re-sending only what changed", async () => {
  const { recordSavings, recordSandbox } = await import("@agungkes/sieve/src/db/client");
  const { recordEvent } = await import("@agungkes/sieve/src/session/events");
  const { pendingReport } = await import("@agungkes/sieve/src/sync/report");
  const env = createTestEnv();
  const server = Bun.serve({ port: 0, fetch: (req) => worker.fetch(req, env) });
  const key = await addKey(env, "usage");
  try {
    const db = openDb(":memory:");
    const sync = createSyncWorker(db, createCloudAdapter({ SIEVE_CLOUD_URL: server.url.href, SIEVE_API_KEY: key })!);
    recordSavings(db, 20_000, 1_000);
    recordSandbox(db, 50_000, 200);
    recordEvent(db, { sessionId: "s-1", root: "/repo", agent: "claude-code", kind: "prompt", body: "fix the login bug, mail me at dev@example.com" });
    await sync.report();
    expect(sync.status().connected).toBe(true);

    const rows = (sql: string) => env.DB.prepare(sql).all<Record<string, unknown>>().then((r) => r.results);
    expect(await rows("SELECT output_raw, output_sent, sdk_read, sdk_printed, calls FROM usage_daily")).toEqual([
      { output_raw: 20_000, output_sent: 1_000, sdk_read: 50_000, sdk_printed: 200, calls: 1 },
    ]);
    const [session] = await rows("SELECT id, agent, events, digest FROM sessions");
    expect(session).toMatchObject({ id: "s-1", agent: "claude-code", events: 1 });
    expect(String(session!.digest)).toContain("fix the login bug");

    expect(pendingReport(db, "m", { sessions: true })).toBeNull();
    recordSavings(db, 5_000, 500);
    await sync.report();
    expect(await rows("SELECT output_raw, calls FROM usage_daily")).toEqual([{ output_raw: 25_000, calls: 2 }]);
    expect(await rows("SELECT count(*) AS n FROM sessions")).toEqual([{ n: 1 }]);
  } finally {
    server.stop(true);
  }
});
