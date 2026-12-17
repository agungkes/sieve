import type { Database } from "../db/sqlite";
import { byteLen, truncateBytes } from "@agungkes/sieve-core";
import { sourceIdOf } from "../db/fts";
import { isSecretFile } from "../sdk/workspace";
import { redact } from "./redact";

/** Largest body stored on an event; anything longer is indexed in full and referenced by source id. */
export const EVENT_BODY_BYTES = 4096;
export const DEFAULT_SESSION_DAYS = 365;

export type EventKind = "prompt" | "cmd" | "edit" | "toolerr" | "index" | "decision" | "memory" | "tool" | "steer";

export interface SessionEvent {
  sessionId: string;
  root: string;
  agent: "claude-code" | "mcp";
  kind: EventKind;
  tool?: string;
  key?: string;
  path?: string | null;
  ok?: boolean;
  exitCode?: number | null;
  body?: string;
  sourceId?: string | null;
  /** Output still to index under `sourceId`; not stored. The hook records the event first, then indexes this. */
  pending?: PendingIndex;
}

export interface PendingIndex {
  content: string;
  label: string;
}

export function recordEvent(db: Database, e: SessionEvent): void {
  db.run(
    `INSERT INTO session_events (session_id, root, agent, kind, tool, key, path, ok, exit_code, body, source_id, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      e.sessionId,
      e.root,
      e.agent,
      e.kind,
      e.tool ?? "",
      truncateBytes(e.key ?? "", 500),
      e.path ?? null,
      e.ok === false ? 0 : 1,
      e.exitCode ?? null,
      e.body ?? "",
      e.sourceId ?? null,
      Date.now(),
    ],
  );
}

/** Redacts, then keeps at most 4 KB on the event; longer text is left pending, to be indexed in full under `sourceId`. */
export function storeBody(text: string, label: string): Pick<SessionEvent, "body" | "sourceId" | "pending"> {
  const clean = redact(text);
  if (byteLen(clean) <= EVENT_BODY_BYTES) return { body: clean, sourceId: null };
  return { body: truncateBytes(clean, EVENT_BODY_BYTES), sourceId: sourceIdOf(clean), pending: { content: clean, label: redact(label) } };
}

/** Drops events older than `days`, and indexed session output that only they referenced. */
export function pruneEvents(db: Database, days = sessionDays()): void {
  const cutoff = Date.now() - days * 86_400_000;
  db.transaction(() => {
    db.run("DELETE FROM session_events WHERE created_at < ?", [cutoff]);
    const stale = "SELECT id FROM sources WHERE kind IN ('session', 'pending') AND created_at < ?";
    db.run(`DELETE FROM chunks WHERE source_id IN (${stale})`, [cutoff]);
    db.run(`DELETE FROM sources WHERE id IN (${stale})`, [cutoff]);
  })();
}

export function sessionDays(): number {
  const days = Number(process.env.SIEVE_SESSION_DAYS);
  return Number.isFinite(days) && days > 0 ? days : DEFAULT_SESSION_DAYS;
}

/** Collapses whitespace so `git  status` and `git status` count as the same command. */
export const canonicalCommand = (command: string): string => command.trim().replace(/\s+/g, " ");

const exitCodeOf = (text: string): number | null => {
  const m = /exit(?:ed with)? code:?\s*(-?\d+)/i.exec(text);
  return m ? Number(m[1]) : null;
};

/** Plain text out of the shapes Claude Code uses for tool responses (strings, {stdout, stderr}, content blocks, Read's file object). */
export function responseText(r: unknown): string {
  if (r == null) return "";
  if (typeof r === "string") return r;
  if (Array.isArray(r)) return r.map(responseText).filter(Boolean).join("\n");
  if (typeof r === "object") {
    const o = r as Record<string, unknown>;
    if (typeof o.text === "string") return o.text;
    if (typeof o.stdout === "string" || typeof o.stderr === "string") {
      return [o.stdout, o.stderr].filter((x): x is string => typeof x === "string" && x.length > 0).join("\n");
    }
    if (Array.isArray(o.content)) return responseText(o.content);
    const file = o.file as { content?: unknown } | undefined;
    if (file && typeof file.content === "string") return file.content;
    return JSON.stringify(o);
  }
  return String(r);
}

const stableJson = (value: unknown): string =>
  JSON.stringify(value, (_k, v) => (v && typeof v === "object" && !Array.isArray(v) ? Object.fromEntries(Object.entries(v).sort()) : v));

export interface HookPayload {
  hook_event_name?: string;
  session_id?: string;
  cwd?: string;
  tool_name?: string;
  tool_input?: Record<string, unknown>;
  tool_response?: unknown;
  error?: string;
  prompt?: string;
  source?: string;
}

const SHELL_TOOLS = new Set(["Bash", "PowerShell"]);
const EDIT_TOOLS = new Set(["Edit", "Write", "MultiEdit", "NotebookEdit"]);
// sieve records its own tool calls in the server, tagged with Claude's session id; recording them here would double them.
const isOwnTool = (tool: string) => /^mcp__.+__sieve_[a-z_]+$/.test(tool);

/**
 * Maps a Claude Code hook payload to a journal event, following context-mode's model: prompts, shell commands,
 * edits (path only), failures and decisions are recorded; successful reads, searches, fetches and MCP calls only
 * when their output is over 4 KB, in which case the output is left `pending` for the caller to index. `.env` contents
 * are never stored.
 */
export function eventFromHook(p: HookPayload, root: string): SessionEvent | null {
  const sessionId = p.session_id;
  if (!sessionId) return null;
  const base = { sessionId, root, agent: "claude-code" as const };

  if (p.hook_event_name === "UserPromptSubmit") {
    if (typeof p.prompt !== "string" || !p.prompt.trim()) return null;
    return { ...base, kind: "prompt", ...storeBody(p.prompt, "prompt") };
  }
  if (p.hook_event_name !== "PostToolUse" && p.hook_event_name !== "PostToolUseFailure") return null;

  const tool = p.tool_name ?? "";
  if (!tool || isOwnTool(tool)) return null;
  const input = p.tool_input ?? {};
  const path = (input.file_path ?? input.notebook_path ?? input.path) as string | undefined;
  const command = typeof input.command === "string" ? canonicalCommand(input.command) : "";

  if (p.hook_event_name === "PostToolUseFailure") {
    const error = String(p.error ?? responseText(p.tool_response) ?? "");
    const key = SHELL_TOOLS.has(tool) ? `${tool}:${command}` : `${tool}:${path ?? stableJson(input)}`;
    return { ...base, kind: "toolerr", tool, key: redact(key), path: path ?? null, ok: false, exitCode: exitCodeOf(error), ...storeBody(error, `${tool} error`) };
  }

  if (SHELL_TOOLS.has(tool)) {
    const output = responseText(p.tool_response);
    return { ...base, kind: "cmd", tool, key: redact(command), exitCode: 0, ...storeBody(output, `$ ${command}`) };
  }
  if (EDIT_TOOLS.has(tool)) {
    return path ? { ...base, kind: "edit", tool, key: path, path } : null;
  }
  if (tool === "AskUserQuestion") {
    const questions = (input.questions as Array<{ question?: string }> | undefined) ?? [];
    const key = questions.map((q) => q.question ?? "").filter(Boolean).join(" | ");
    return { ...base, kind: "decision", tool, key: redact(key), ...storeBody(responseText(p.tool_response), "decision") };
  }
  if (path && isSecretFile(path)) return null;
  const output = responseText(p.tool_response);
  if (byteLen(output) <= EVENT_BODY_BYTES) return null;
  const hint = path ?? (input.url as string | undefined) ?? (input.pattern as string | undefined) ?? (input.query as string | undefined) ?? "";
  const label = `${tool}${hint ? `: ${hint}` : ""}`;
  const clean = redact(output);
  return { ...base, kind: "index", tool, key: redact(label), path: path ?? null, sourceId: sourceIdOf(clean), pending: { content: clean, label: redact(label) } };
}
