import { setTimeout as sleep } from "node:timers/promises";
import type { Database } from "../db/sqlite";
import {
  type ChunksPayload,
  chunksPayloadSchema,
  type EntityType,
  MAX_EVENT_PAYLOAD_BYTES,
  MAX_PUSH_EVENTS,
  type MemoryPayload,
  memoryPayloadSchema,
  type SyncEvent,
  byteLen,
} from "@agungkes/sieve-core";
import { importSource } from "../db/fts";
import { type Memory, upsertMemory } from "../db/memory";
import { type CloudAdapter, CloudError } from "./adapter";
import { machineId, pendingReport } from "./report";

const RETRY_INTERVAL_MS = 60_000;
const MAX_PULL_PAGES = 10;

export interface SyncStatus {
  configured: boolean;
  connected: boolean;
  host?: string;
  projectId?: string;
  pending: number;
  failed: number;
  lastError?: string;
}

export const memoryEvent = (m: Memory): MemoryPayload => ({
  key: m.key,
  content: m.content,
  tags: m.tags,
  updated_at: m.updated_at,
});

/** Pulled events are untrusted input: anything that fails validation is skipped. */
function applyEvent(db: Database, event: SyncEvent): boolean {
  if (event.entity_type === "memory") {
    const p = memoryPayloadSchema.safeParse(event.payload);
    return p.success && upsertMemory(db, { ...p.data, scope: "cloud" }, { ifNewer: true }) !== null;
  }
  const p = chunksPayloadSchema.safeParse(event.payload);
  // Imported as "shared" so remote data can never pose as a local memory or exec output.
  return p.success && importSource(db, p.data.source_id, { label: p.data.label, kind: "shared" }, p.data.chunks);
}

// 401/403 mean bad credentials and 408/429 are transient: keep those queued for a later retry.
const isPermanentRejection = (e: unknown) =>
  e instanceof CloudError && e.status >= 400 && e.status < 500 && ![401, 403, 408, 429].includes(e.status);

export function createSyncWorker(db: Database, adapter: CloudAdapter | null, opts: { sessions?: boolean } = {}) {
  let connected = false;
  let lastError: string | undefined;
  let inFlight: Promise<void> | null = null;
  let rerun = false;

  const markOk = () => {
    connected = true;
    lastError = undefined;
  };
  const markFailed = (e: unknown) => {
    connected = false;
    lastError = e instanceof Error ? e.message : String(e);
  };

  async function drain(): Promise<void> {
    if (!adapter) return;
    for (;;) {
      const rows = db
        .query<{ id: string; entity_type: EntityType; payload: string; created_at: number }, [number]>(
          "SELECT id, entity_type, payload, created_at FROM sync_outbox WHERE status = 'pending' ORDER BY created_at LIMIT ?",
        )
        .all(MAX_PUSH_EVENTS);
      if (!rows.length) return;
      const ids = rows.map((r) => r.id);
      const placeholders = ids.map(() => "?").join(",");
      try {
        await adapter.push(rows.map((r) => ({ ...r, payload: JSON.parse(r.payload) })));
        markOk();
        db.run(`DELETE FROM sync_outbox WHERE id IN (${placeholders})`, ids);
      } catch (e) {
        if (!isPermanentRejection(e)) return markFailed(e);
        // The server is reachable but refuses this batch; park it so it cannot block newer events.
        connected = true;
        lastError = e instanceof Error ? e.message : String(e);
        db.run(`UPDATE sync_outbox SET status = 'failed' WHERE id IN (${placeholders})`, ids);
      }
    }
  }

  /** Pushes pending outbox rows. Never throws; concurrent calls share one run and re-check for late arrivals. */
  function flush(): Promise<void> {
    if (inFlight) {
      rerun = true;
      return inFlight;
    }
    inFlight = (async () => {
      do {
        rerun = false;
        await drain();
      } while (rerun && connected);
    })()
      .catch(markFailed)
      .finally(() => {
        inFlight = null;
      });
    return inFlight;
  }

  /** Throws if the payload exceeds what the cloud accepts, so the caller can report it instead of queueing a dead event. */
  function enqueue(entityType: EntityType, payload: MemoryPayload | ChunksPayload): void {
    const json = JSON.stringify(payload);
    if (byteLen(json) > MAX_EVENT_PAYLOAD_BYTES) {
      throw new Error(`Too large to sync: ${byteLen(json)} bytes (limit ${MAX_EVENT_PAYLOAD_BYTES})`);
    }
    db.run("INSERT INTO sync_outbox (id, entity_type, payload, status, created_at) VALUES (?, ?, ?, 'pending', ?)", [
      crypto.randomUUID(),
      entityType,
      json,
      Date.now(),
    ]);
    void flush();
  }

  /**
   * Pulls remote events (up to MAX_PULL_PAGES pages) and applies them. Waits at most `budgetMs`; a slower pull keeps
   * running in the background (bounded by the adapter's 5 s timeout) and applies when it lands.
   */
  async function pull(budgetMs = 1000): Promise<number | "pending"> {
    if (!adapter) return 0;
    const task = (async () => {
      let applied = 0;
      for (let pages = 0; pages < MAX_PULL_PAGES; pages++) {
        const cursor = db
          .query<{ value: string }, []>("SELECT value FROM sync_state WHERE key = 'pull_cursor'")
          .get()?.value;
        const page = await adapter.pull(cursor);
        db.transaction(() => {
          for (const event of page.events) if (applyEvent(db, event)) applied++;
          db.run(
            "INSERT INTO sync_state (key, value) VALUES ('pull_cursor', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
            [page.cursor],
          );
        })();
        markOk();
        if (!page.has_more) break;
      }
      return applied;
    })().catch((e) => {
      markFailed(e);
      return 0;
    });
    return Promise.race([task, sleep(budgetMs).then(() => "pending" as const)]);
  }

  let reporting = false;
  /** Sends usage totals and session digests that changed since the last accepted report. Never throws. */
  async function report(): Promise<void> {
    if (!adapter || reporting) return;
    reporting = true;
    try {
      const pending = pendingReport(db, machineId(), { sessions: opts.sessions ?? true });
      if (!pending) return;
      await adapter.report(pending.body);
      pending.commit();
      markOk();
    } catch (e) {
      // An older Worker without the report endpoint answers 404; that must not mark the sync connection as down.
      if (!(e instanceof CloudError && e.status === 404)) markFailed(e);
    } finally {
      reporting = false;
    }
  }

  /** Flushes and reports once now, then every minute. The timer is unref'd so it never keeps the process alive. */
  function start(): void {
    if (!adapter) return;
    void flush();
    void report();
    setInterval(() => {
      void flush();
      void report();
    }, RETRY_INTERVAL_MS).unref();
  }

  function status(): SyncStatus {
    const count = (s: string) =>
      db.query<{ n: number }, [string]>("SELECT count(*) AS n FROM sync_outbox WHERE status = ?").get(s)?.n ?? 0;
    return {
      configured: adapter !== null,
      connected,
      host: adapter?.host,
      projectId: adapter?.projectId,
      pending: count("pending"),
      failed: count("failed"),
      lastError,
    };
  }

  return { enqueue, flush, pull, report, start, status, isConfigured: adapter !== null };
}

export type SyncWorker = ReturnType<typeof createSyncWorker>;

export function formatSyncStatus(s: SyncStatus): string {
  const queue = `${s.pending} pending in outbox${s.failed ? `, ${s.failed} rejected` : ""}`;
  if (!s.configured) return `cloud sync: Offline / Local-Only (SIEVE_CLOUD_URL not set), ${queue}`;
  if (s.connected) return `cloud sync: Connected to ${s.host} (project ${s.projectId ?? "from API key"}), ${queue}`;
  return `cloud sync: Offline / Local-Only (${s.lastError ?? "not contacted yet"}), ${queue}`;
}
