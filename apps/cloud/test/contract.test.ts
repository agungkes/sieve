import { expect, test } from "bun:test";
import { openDb } from "@agungkes/sieve/src/db/client";
import { recallMemories, upsertMemory } from "@agungkes/sieve/src/db/memory";
import { createCloudAdapter } from "@agungkes/sieve/src/sync/adapter";
import { createSyncWorker, memoryEvent } from "@agungkes/sieve/src/sync/worker";
import worker from "@worker/index";
import { createTestEnv } from "./d1";
import { addKey } from "./helpers";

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
