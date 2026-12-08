#!/usr/bin/env bun
/**
 * Claude Code session journal hook for PostToolUse, PostToolUseFailure, UserPromptSubmit and SessionStart.
 * Writes events straight into the project's index (no daemon round trip) and, on SessionStart, injects a digest of
 * the previous session (or of this one after a compaction or resume). Always exits 0; errors go to hook-errors.log.
 */
import { appendFileSync, mkdirSync, realpathSync } from "node:fs";
import { dirname, join } from "node:path";
import { openDb } from "../src/db/client";
import { sieveHome } from "../src/paths";
import { currentIndexPath, registerRoot } from "../src/project";
import { eventFromHook, type HookPayload, pruneEvents, recordEvent } from "../src/session/events";
import { latestSession, summarizeSession } from "../src/session/summary";

// The daemon may hold the write lock briefly; a hook never waits long for it (the event is dropped instead).
const HOOK_BUSY_MS = 250;

export function handle(p: HookPayload): string | null {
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
      const current = p.session_id ?? "";
      const continuing = p.source === "compact" || p.source === "resume";
      const target = continuing ? current : latestSession(db, root, current);
      const summary = target ? summarizeSession(db, target) : null;
      if (!summary) return null;
      const intro = continuing
        ? "sieve: state of this session so far (recorded automatically)"
        : "sieve: your previous session in this folder (recorded automatically; sieve_resume shows more)";
      return JSON.stringify({ hookSpecificOutput: { hookEventName: "SessionStart", additionalContext: `${intro}\n${summary}` } });
    }
    const event = eventFromHook(db, p, root);
    if (event) recordEvent(db, event);
    return null;
  } finally {
    db.close();
  }
}

if (import.meta.main) {
  try {
    if (process.env.SIEVE_HOOKS !== "off" && process.env.SIEVE_SESSION !== "off") {
      const out = handle(JSON.parse(await Bun.stdin.text()) as HookPayload);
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
