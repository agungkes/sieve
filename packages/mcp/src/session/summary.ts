import type { Database } from "../db/sqlite";
import { byteLen, truncateBytes } from "@agungkes/sieve-core";

export const SUMMARY_BYTES = 2048;
const LINE_CHARS = 160;

interface EventRow {
  seq: number;
  session_id: string;
  agent: string;
  kind: string;
  tool: string;
  key: string;
  path: string | null;
  ok: number;
  exit_code: number | null;
  body: string;
  source_id: string | null;
  created_at: number;
}

/** Most recent session recorded for this checkout, optionally skipping one (the caller's own). */
export function latestSession(db: Database, root: string, exclude?: string): string | null {
  const row = db
    // The newest row of another session names the session with the highest max(seq), without grouping the whole journal.
    .query<{ session_id: string }, [string, string]>(
      "SELECT session_id FROM session_events WHERE root = ? AND session_id != ? ORDER BY seq DESC LIMIT 1",
    )
    .get(root, exclude ?? "");
  return row?.session_id ?? null;
}

const oneLine = (text: string, max = LINE_CHARS) => {
  const line = text.split("\n").map((l) => l.trim()).find(Boolean) ?? "";
  return line.length > max ? `${line.slice(0, max - 3)}...` : line;
};
const time = (ms: number) => new Date(ms).toISOString().slice(0, 16).replace("T", " ");

/**
 * Deterministic digest of one session, at most 2 KB: what was asked last, errors that never got a later success,
 * files changed, decisions and memories, earlier requests, sieve calls and indexed output. Sections are filled in
 * that order until the budget runs out; whatever is left over is counted on the last line.
 */
export function summarizeSession(db: Database, sessionId: string, budget = SUMMARY_BYTES): string | null {
  const rows = db
    .query<EventRow, [string]>("SELECT * FROM session_events WHERE session_id = ? ORDER BY seq")
    .all(sessionId);
  if (!rows.length) return null;

  const prompts = rows.filter((r) => r.kind === "prompt");
  const last = prompts.at(-1);
  const isResolved = (err: EventRow) => {
    const key = err.tool && err.key.startsWith(`${err.tool}:`) ? err.key.slice(err.tool.length + 1) : err.key;
    return rows.some(
      (r) => r.seq > err.seq && r.ok === 1 && r.kind !== "toolerr" && (r.key === key || r.key === err.key || (!!err.path && r.path === err.path)),
    );
  };
  const edits = new Map<string, number>();
  for (const r of rows.filter((r) => r.kind === "edit" && r.path)) edits.set(r.path!, (edits.get(r.path!) ?? 0) + 1);
  const decisions = new Map<string, EventRow>();
  for (const r of rows.filter((r) => r.kind === "decision")) decisions.set(r.key, r);

  const sections: Array<[string, string[]]> = [
    [
      "open errors",
      rows
        .filter((r) => r.kind === "toolerr" && !isResolved(r))
        .reverse()
        .map((r) => `${r.tool}: ${oneLine(r.key, 70)}${r.body ? ` -> ${oneLine(r.body, 70)}` : ""} (seq ${r.seq})`),
    ],
    ["changed files", [...edits].reverse().map(([path, n]) => (n > 1 ? `${path} x${n}` : path))],
    ["decisions", [...decisions.values()].reverse().map((r) => `${oneLine(r.key, 80)} -> ${oneLine(r.body, 70)}`)],
    ["memories saved", rows.filter((r) => r.kind === "memory").reverse().map((r) => r.key)],
    [
      "earlier requests",
      prompts
        .filter((r) => r !== last)
        .reverse()
        .map((r) => oneLine(r.body)),
    ],
    ["sieve calls", rows.filter((r) => r.kind === "tool").reverse().map((r) => `${r.tool}: ${oneLine(r.key, 120)}${r.ok ? "" : " (failed)"}`)],
    ["indexed output", rows.filter((r) => r.kind === "index").reverse().map((r) => `${r.source_id}  ${oneLine(r.key, 100)}`)],
  ];

  const first = rows[0]!;
  const header = `session ${sessionId.slice(0, 8)} (${first.agent}, ${time(first.created_at)} to ${time(rows.at(-1)!.created_at)}, ${rows.length} events)`;
  const out = [header];
  if (last) out.push(`now: ${oneLine(last.body)}`);
  const footer = "more: sieve_resume({ seq }) shows one event in full; sieve_search({ queries, source_id }) searches indexed output";
  let used = byteLen(out.join("\n")) + byteLen(footer) + 40;
  const skipped: string[] = [];
  for (const [title, items] of sections) {
    if (!items.length) continue;
    const head = `${title}:`;
    let taken = 0;
    for (const item of items) {
      const line = `- ${item}`;
      const cost = byteLen(line) + 1 + (taken === 0 ? byteLen(head) + 1 : 0);
      if (used + cost > budget) break;
      if (taken === 0) out.push(head);
      out.push(line);
      used += cost;
      taken++;
    }
    if (taken < items.length) skipped.push(`${items.length - taken} ${title}`);
  }
  if (skipped.length) out.push(`not shown: ${skipped.join(", ")}`);
  out.push(footer);
  return truncateBytes(out.join("\n"), budget);
}

/** One event in full (body up to 4 KB) with a pointer to its indexed output. */
export function describeEvent(db: Database, seq: number): string | null {
  const r = db.query<EventRow, [number]>("SELECT * FROM session_events WHERE seq = ?").get(seq);
  if (!r) return null;
  const meta = [
    `seq ${r.seq}`,
    r.kind,
    r.tool,
    r.ok ? "ok" : "failed",
    r.exit_code != null ? `exit ${r.exit_code}` : "",
    time(r.created_at),
    `session ${r.session_id.slice(0, 8)}`,
  ].filter(Boolean);
  const parts = [meta.join(" | ")];
  if (r.key) parts.push(`key: ${r.key}`);
  if (r.path) parts.push(`path: ${r.path}`);
  if (r.body) parts.push(r.body);
  if (r.source_id) parts.push(`full output indexed as ${r.source_id}: sieve_search({ queries: [...], source_id: "${r.source_id}" })`);
  return parts.join("\n");
}
