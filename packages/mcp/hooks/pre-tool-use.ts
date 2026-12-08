#!/usr/bin/env bun
/**
 * Claude Code PreToolUse hook: sends large file reads and raw web fetches to sieve instead of the context.
 * Fails open: any error, unknown payload or SIEVE_HOOKS=off lets the tool call through.
 */
import { isBlockedIp } from "@agungkes/sieve-core";
import { isAbsolute, relative, resolve } from "node:path";

export const LARGE_READ_BYTES = 16_384;
export const ALLOW_MARKER = "# sieve-allow";
// Claude reads these visually or through a dedicated parser; sieve cannot index them.
const NON_TEXT = /\.(png|jpe?g|gif|webp|bmp|ico|tiff?|pdf|ipynb)$/i;
// Output written to a file, or headers only, never reaches the context.
const WRITES_TO_FILE = /(^|\s)(-o|-O|--output|--remote-name|--output-document|-I|--head)(\s|=|$)|\s>{1,2}\s*[^\s&|]/;

export interface HookPayload {
  tool_name?: string;
  tool_input?: Record<string, unknown>;
  cwd?: string;
}

function isLocalHost(host: string): boolean {
  const h = host.replace(/^\[|\]$/g, "").toLowerCase();
  if (h === "localhost" || h.endsWith(".localhost") || h.endsWith(".local")) return true;
  return /^[\d.]+$|:/.test(h) && isBlockedIp(h);
}

function readReason(input: Record<string, unknown>, cwd: string): string | null {
  const path = input.file_path;
  if (typeof path !== "string" || input.offset != null || input.limit != null || NON_TEXT.test(path)) return null;
  const abs = isAbsolute(path) ? path : resolve(cwd, path);
  const size = Bun.file(abs).size;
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
      return !isLocalHost(new URL(raw).hostname);
    } catch {
      return false;
    }
  });
  if (!external.length) return null;
  return (
    `Raw curl/wget output lands in the context. Use sieve_execute with sdk.http.fetchJson / fetchText and filter ` +
    `inside the script, or sieve_index({ url: ${JSON.stringify(external[0])} }) for pages. ` +
    `Saving to a file (-o) is allowed; append "${ALLOW_MARKER}" to the command to bypass this check.`
  );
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
      return bashReason(input);
    default:
      return null;
  }
}

if (import.meta.main) {
  try {
    if (process.env.SIEVE_HOOKS !== "off") {
      const reason = decide(JSON.parse(await Bun.stdin.text()) as HookPayload);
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
