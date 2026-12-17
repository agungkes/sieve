#!/usr/bin/env bun
/**
 * Claude Code PreToolUse hook: sends large file reads, raw web fetches and shell commands known to print a lot to
 * sieve instead of the context. Fails open: any error, unknown payload or SIEVE_HOOKS=off lets the tool call through.
 */
import { isBlockedIp } from "@agungkes/sieve-core";
import { existsSync, realpathSync, statSync } from "node:fs";
import { isAbsolute, relative, resolve } from "node:path";
import { openDb } from "../src/db/client";
import { currentIndexPath } from "../src/project";
import { readStdin } from "../src/runtime";
import { steerReason } from "../src/session/steer";

export const LARGE_READ_BYTES = 16_384;
export const ALLOW_MARKER = "# sieve-allow";
// Claude reads these visually or through a dedicated parser; sieve cannot index them.
const NON_TEXT = /\.(png|jpe?g|gif|webp|bmp|ico|tiff?|pdf|ipynb)$/i;
// Output written to a file, or headers only, never reaches the context.
const WRITES_TO_FILE = /(^|\s)(-o|-O|--output|--remote-name|--output-document|-I|--head)(\s|=|$)|\s>{1,2}\s*[^\s&|]/;

export interface HookPayload {
  session_id?: string;
  tool_name?: string;
  tool_input?: Record<string, unknown>;
  cwd?: string;
}

function isLocalHost(host: string): boolean {
  const h = host.replace(/^\[|\]$/g, "").toLowerCase();
  if (h === "localhost" || h.endsWith(".localhost") || h.endsWith(".local")) return true;
  return /^[\d.]+$|:/.test(h) && isBlockedIp(h);
}

/** SIEVE_ALLOW_HOSTS: comma-separated hosts; an entry also covers its subdomains ("atlassian.net", "*.atlassian.net"). */
function isAllowedHost(host: string): boolean {
  const h = host.toLowerCase();
  return (process.env.SIEVE_ALLOW_HOSTS ?? "")
    .split(",")
    .map((e) => e.trim().toLowerCase().replace(/^\*?\./, ""))
    .some((e) => e && (h === e || h.endsWith(`.${e}`)));
}

function readReason(input: Record<string, unknown>, cwd: string): string | null {
  const path = input.file_path;
  if (typeof path !== "string" || input.offset != null || input.limit != null || NON_TEXT.test(path)) return null;
  const abs = isAbsolute(path) ? path : resolve(cwd, path);
  const size = statSync(abs, { throwIfNoEntry: false })?.size ?? 0;
  if (!(size > LARGE_READ_BYTES)) return null;
  const rel = relative(cwd, abs);
  const shown = rel && !rel.startsWith("..") ? rel : abs;
  return (
    `${shown} is ${Math.round(size / 1024)} KB; reading it whole floods the context. ` +
    `Use sieve_index({ path: ${JSON.stringify(shown)} }) then sieve_search({ queries: [...] }), ` +
    `or sieve_execute to extract only what you need, or Read again with offset/limit for a specific range.`
  );
}

function fetchReason(input: Record<string, unknown>): string {
  const url = typeof input.url === "string" ? input.url : "<url>";
  return (
    `Fetch through sieve instead of WebFetch: sieve_index({ url: ${JSON.stringify(url)} }) for pages and docs, ` +
    `then sieve_search; or sieve_execute with sdk.http.fetchJson / fetchText for APIs, printing only the fields you need.`
  );
}

function bashReason(input: Record<string, unknown>): string | null {
  const command = input.command;
  if (typeof command !== "string" || command.includes(ALLOW_MARKER)) return null;
  if (!/\b(curl|wget)\b/.test(command) || WRITES_TO_FILE.test(command)) return null;
  const external = (command.match(/https?:\/\/[^\s'"`)]+/g) ?? []).filter((raw) => {
    try {
      const host = new URL(raw).hostname;
      return !isLocalHost(host) && !isAllowedHost(host);
    } catch {
      return false;
    }
  });
  if (!external.length) return null;
  return (
    `Raw curl/wget output lands in the context. Use sieve_execute with sdk.http.fetchJson / fetchText and filter ` +
    `inside the script, or sieve_index({ url: ${JSON.stringify(external[0])} }) for pages. ` +
    `Saving to a file (-o) is allowed; append "${ALLOW_MARKER}" to the command to bypass this check, ` +
    `or list the host in SIEVE_ALLOW_HOSTS.`
  );
}

/** Declines once per session a command whose journaled output was large; never creates an index. */
function steerBash(p: HookPayload): string | null {
  const command = p.tool_input?.command;
  if (typeof command !== "string" || command.includes(ALLOW_MARKER) || !p.session_id || !p.cwd) return null;
  if (process.env.SIEVE_SESSION === "off") return null;
  try {
    const root = realpathSync(p.cwd);
    const path = currentIndexPath(root);
    if (!path || !existsSync(path)) return null;
    const db = openDb(path);
    try {
      db.exec("PRAGMA busy_timeout = 250;");
      return steerReason(db, p.session_id, root, command);
    } finally {
      db.close();
    }
  } catch {
    return null;
  }
}

/** Returns a deny reason, or null to let the call through. */
export function decide(payload: HookPayload): string | null {
  const input = payload.tool_input ?? {};
  const cwd = payload.cwd ?? process.cwd();
  switch (payload.tool_name) {
    case "Read":
      return readReason(input, cwd);
    case "WebFetch":
      return fetchReason(input);
    case "Bash":
      return bashReason(input) ?? steerBash(payload);
    default:
      return null;
  }
}

if (import.meta.main) {
  try {
    if (process.env.SIEVE_HOOKS !== "off") {
      const reason = decide(JSON.parse(await readStdin()) as HookPayload);
      if (reason) {
        console.log(
          JSON.stringify({
            hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason: reason },
          }),
        );
      }
    }
  } catch {}
  process.exit(0);
}
