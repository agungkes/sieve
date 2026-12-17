#!/usr/bin/env bun
/**
 * Claude Code session journal hook for PostToolUse, PostToolUseFailure, UserPromptSubmit and SessionStart.
 * Writes events straight into the project's index (no daemon round trip) and, on SessionStart, injects a digest of
 * the previous session (or of this one after a compaction or resume). Always exits 0; errors go to hook-errors.log.
 */
import { appendFileSync, mkdirSync, readFileSync, realpathSync } from "node:fs";
import { dirname, join } from "node:path";
import { openDb } from "../src/db/client";
import { sieveHome } from "../src/paths";
import { currentIndexPath, registerRoot } from "../src/project";
import { RULES_TEMPLATE, readStdin } from "../src/runtime";
import { INDEX_PENDING_FLAG, indexSessionOutput, resumePendingIndex, runPendingIndex } from "../src/session/deferred";
import { eventFromHook, type HookPayload, pruneEvents, recordEvent } from "../src/session/events";
import { latestSession, summarizeSession } from "../src/session/summary";

// The daemon may hold the write lock briefly; a hook never waits long for it (the event is dropped instead).
const HOOK_BUSY_MS = 250;

/** `rules` is the agent rules text; the Claude Code plugin passes it on SessionStart because a plugin cannot edit CLAUDE.md. */
export function handle(p: HookPayload, rules?: string): string | null {
  const digest = journal(p);
  if (p.hook_event_name !== "SessionStart") return null;
  const context = [rules, digest].filter(Boolean).join("\n\n");
  return context ? JSON.stringify({ hookSpecificOutput: { hookEventName: "SessionStart", additionalContext: context } }) : null;
}

/** Records the event; on SessionStart returns the digest of the session to pick up, if any. */
function journal(p: HookPayload): string | null {
  if (!p.cwd) return null;
  const root = realpathSync(p.cwd);
  const path = currentIndexPath(root);
  if (!path) return null;
  const db = openDb(path);
  try {
    db.exec(`PRAGMA busy_timeout = ${HOOK_BUSY_MS};`);
    registerRoot(root, dirname(path));
    if (p.hook_event_name === "SessionStart") {
      pruneEvents(db);
      resumePendingIndex();
      const current = p.session_id ?? "";
      const continuing = p.source === "compact" || p.source === "resume";
      const target = continuing ? current : latestSession(db, root, current);
      const summary = target ? summarizeSession(db, target) : null;
      if (!summary) return null;
      const intro = continuing
        ? "sieve: state of this session so far (recorded automatically)"
        : "sieve: your previous session in this folder (recorded automatically; sieve_resume shows more)";
      return `${intro}\n${summary}`;
    }
    const event = eventFromHook(p, root);
    if (!event) return null;
    // The event first: indexing a big output takes seconds, and a hook killed then must not lose the event too.
    recordEvent(db, event);
    if (event.pending) indexSessionOutput(db, root, event.pending);
    return null;
  } finally {
    db.close();
  }
}

if (import.meta.main) {
  try {
    const flag = process.argv.indexOf(INDEX_PENDING_FLAG);
    if (flag >= 0) runPendingIndex(process.argv[flag + 1]);
    else if (process.env.SIEVE_HOOKS !== "off" && process.env.SIEVE_SESSION !== "off") {
      const rules = process.argv.includes("--rules") ? readFileSync(RULES_TEMPLATE, "utf8").trim() : undefined;
      const out = handle(JSON.parse(await readStdin()) as HookPayload, rules);
      if (out) console.log(out);
    }
  } catch (e) {
    try {
      mkdirSync(sieveHome(), { recursive: true, mode: 0o700 });
      appendFileSync(join(sieveHome(), "hook-errors.log"), `${new Date().toISOString()} ${e instanceof Error ? e.stack ?? e.message : String(e)}\n`);
    } catch {}
  }
  process.exit(0);
}
