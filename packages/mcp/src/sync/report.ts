import type { Database } from "../db/sqlite";
import { MAX_REPORT_DAYS, MAX_REPORT_SESSIONS, type ReportRequest, type SessionReport, type UsageDay } from "@agungkes/sieve-core";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { utcDay } from "../db/client";
import { sieveHome } from "../paths";
import { summarizeSession } from "../session/summary";

/** Random id for this machine, so two machines of one user report separate daily totals. */
export function machineId(): string {
  const file = join(sieveHome(), "machine-id");
  if (existsSync(file)) {
    const id = readFileSync(file, "utf8").trim();
    if (/^[\w-]{1,100}$/.test(id)) return id;
  }
  const id = crypto.randomUUID();
  mkdirSync(sieveHome(), { recursive: true, mode: 0o700 });
  writeFileSync(file, `${id}\n`, { mode: 0o600 });
  return id;
}

const state = (db: Database, key: string) =>
  db.query<{ value: string }, [string]>("SELECT value FROM sync_state WHERE key = ?").get(key)?.value;
const setState = (db: Database, key: string, value: string) =>
  db.run("INSERT INTO sync_state (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value", [key, value]);

function usageSince(db: Database, since: string): UsageDay[] {
  const rows = db
    .query<{ day: string; key: string; value: number }, [string]>("SELECT day, key, value FROM metrics_daily WHERE day >= ? ORDER BY day")
    .all(since);
  const days = new Map<string, UsageDay>();
  for (const r of rows) {
    const d = days.get(r.day) ?? { day: r.day, output_raw: 0, output_sent: 0, sdk_read: 0, sdk_printed: 0, calls: 0 };
    if (r.key === "raw_bytes_intercepted") d.output_raw = r.value;
    else if (r.key === "bytes_sent_to_context") d.output_sent = r.value;
    else if (r.key === "sandbox_bytes_processed") d.sdk_read = r.value;
    else if (r.key === "sandbox_bytes_printed") d.sdk_printed = r.value;
    else if (r.key === "tool_calls") d.calls = r.value;
    days.set(r.day, d);
  }
  return [...days.values()].slice(-MAX_REPORT_DAYS);
}

function sessionsAfter(db: Database, seq: number): Array<SessionReport & { lastSeq: number }> {
  const rows = db
    .query<{ session_id: string; agent: string; started_at: number; ended_at: number; events: number; last_seq: number }, [number, number]>(
      `SELECT session_id, min(agent) AS agent, min(created_at) AS started_at, max(created_at) AS ended_at,
              count(*) AS events, max(seq) AS last_seq
       FROM session_events WHERE session_id IN (SELECT session_id FROM session_events WHERE seq > ?)
       GROUP BY session_id ORDER BY last_seq LIMIT ?`,
    )
    .all(seq, MAX_REPORT_SESSIONS);
  return rows.map((r) => ({
    id: r.session_id,
    agent: r.agent,
    started_at: r.started_at,
    ended_at: r.ended_at,
    events: r.events,
    digest: summarizeSession(db, r.session_id) ?? "",
    lastSeq: r.last_seq,
  }));
}

export interface PendingReport {
  body: ReportRequest;
  /** Call after the server accepted the report. */
  commit(): void;
}

/**
 * What changed since the last accepted report: daily usage from the last reported day on (today's totals keep
 * growing, the server keeps the latest), and sessions with events after the last reported one. Null when nothing
 * changed. Session digests are already redacted and capped at 2 KB; `sessions: false` leaves them out.
 */
export function pendingReport(db: Database, machine: string, opts: { sessions: boolean }): PendingReport | null {
  const since = state(db, "report_day") ?? utcDay(Date.now() - 30 * 86_400_000);
  const usage = usageSince(db, since);
  const usageJson = JSON.stringify(usage);
  const usageChanged = usageJson !== state(db, "report_usage");
  const sessions = opts.sessions ? sessionsAfter(db, Number(state(db, "report_seq") ?? 0)) : [];
  if (!usageChanged && !sessions.length) return null;
  return {
    body: { machine_id: machine, usage: usageChanged ? usage : [], sessions: sessions.map(({ lastSeq: _, ...s }) => s) },
    commit() {
      db.transaction(() => {
        if (usage.length) setState(db, "report_day", usage.at(-1)!.day);
        setState(db, "report_usage", usageJson);
        if (sessions.length) setState(db, "report_seq", String(sessions.at(-1)!.lastSeq));
      })();
    },
  };
}
