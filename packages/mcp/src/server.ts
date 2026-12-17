import { McpServer } from "@modelcontextprotocol/server";
import { readFile } from "node:fs/promises";
import { relative } from "node:path";
import * as z from "zod";
import { byteLen, compactToolSchemas, formatMemories, htmlToMarkdown, truncateBytes } from "@agungkes/sieve-core";
import { EVENT_BODY_BYTES, recordEvent } from "./session/events";
import { redact } from "./session/redact";
import { describeEvent, latestSession, summarizeSession } from "./session/summary";
import { runUpgrade } from "./setup/upgrade";
import { getStats, recordSandbox, recordSavings } from "./db/client";
import { FOLD_MIN_BYTES, foldIsWorthIt, foldOutput } from "./fold";
import { forgetSources, formatHits, indexContent, readSource, search, searchMany } from "./db/fts";
import { recallMemories, upsertMemory } from "./db/memory";
import { discover } from "./registry/capabilities";
import { safeFetch } from "./sandbox/net-guard";
import { DEFAULT_TIMEOUT_MS, formatRun, run, runCode, shellCommand } from "./sandbox/runner";
import type { Project } from "./project";
import { isSecretFile, resolveInRoot } from "./sdk/workspace";
import { formatSyncStatus, memoryEvent } from "./sync/worker";

const queryInput = z.union([z.string().min(1), z.array(z.string().min(1))]);

export const toQueries = (queries: string | string[] | undefined): string[] =>
  [queries ?? []].flat().map((q) => q.trim()).filter(Boolean);

/** Label for an indexed sieve_execute output: the intent, else the script's first comment, else its first real line. */
export function executionLabel(language: string, code: string, intent?: string): string {
  if (intent?.trim()) return `${language}: ${intent.trim()}`;
  const lines = code.split("\n").map((l) => l.trim()).filter(Boolean);
  const comment = lines.find((l) => /^(\/\/|#(?!!))/.test(l));
  if (comment) return `${language}: ${comment.replace(/^(\/\/+|#+)\s*/, "").slice(0, 80)}`;
  if (language === "shell") return `$ ${(lines[0] ?? "").slice(0, 80)}`;
  const first = lines.find((l) => !/^(import\b|from\s+\S+\s+import\b|export \{)/.test(l)) ?? lines[0] ?? "";
  return `${language} (${lines.length} lines): ${first.slice(0, 60)}`;
}

const INLINE_LIMIT = 4096;
// Plain \b would also match file names such as test-failed-1.png or error-context.md.
const ERROR_LINE = /(?<![\w./\\-])(error|errors|fail|failed|failure|exception|panic|fatal|traceback|denied|not found)(?![\w/\\-])/i;
// Final counts of common test runners: Playwright, jest/vitest, bun, mocha, pytest, cargo, go.
const SUMMARY_LINE = [
  /^\s*\d+ (passed|failed|flaky|skipped|did not run|interrupted)\b/,
  /^\s*(Tests?|Test Suites|Test Files|Snapshots):\s+\d/,
  /^\s*\d+ (pass|fail|skip|todo)$/,
  /^\s*Ran \d+ tests? across/,
  /^\s*\d+ (passing|failing|pending)\b/,
  /^=+ .*\b\d+ (passed|failed|errors?)\b.*=+$/,
  /^test result: /,
  /^(FAIL|ok)\s+\S+\s+[\d.]+s$/,
];

const text = (t: string) => ({ content: [{ type: "text" as const, text: t }] });

function tool<A>(fn: (args: A) => Promise<string> | string) {
  return async (args: A) => {
    try {
      return text(await fn(args));
    } catch (e) {
      return { ...text(`Error: ${e instanceof Error ? e.message : String(e)}`), isError: true };
    }
  };
}

/** Merges lines that differ only in paths and numbers into the first one plus a count. */
function mergeSimilar(lines: string[], max: number): string[] {
  const groups = new Map<string, { line: string; n: number }>();
  for (const line of lines) {
    const shape = line.replace(/\S*[\\/]\S*/g, "<path>").replace(/\d+/g, "#").trim();
    const group = groups.get(shape);
    if (group) group.n++;
    else groups.set(shape, { line, n: 1 });
  }
  return [...groups.values()].slice(0, max).map((g) => truncateBytes(g.line, 200) + (g.n > 1 ? ` (x${g.n})` : ""));
}

/** The last test-runner summary lines ("5 failed", "Tests: 2 failed, 9 passed", ...), at most 12. */
export function summaryLines(output: string): string[] {
  const lines = output.split("\n").map((l) => l.trimEnd()).filter((l) => SUMMARY_LINE.some((p) => p.test(l)));
  return [...new Set(lines)].slice(-12).map((l) => truncateBytes(l, 200));
}

export function headTailSummary(output: string): string {
  const lines = output.split("\n");
  const take = (from: string[], budget: number) => {
    const picked: string[] = [];
    for (const line of from) {
      budget -= byteLen(line) + 1;
      if (budget < 0) break;
      picked.push(line);
    }
    return picked;
  };
  const head = take(lines, 1200);
  const tail = take([...lines].reverse(), 1200).reverse();
  const errors = mergeSimilar(lines.filter((l) => ERROR_LINE.test(l)), 10);
  const parts = [`--- head ---\n${head.join("\n")}`, `--- tail ---\n${tail.join("\n")}`];
  if (errors.length) parts.push(`--- error-like lines (${errors.length}) ---\n${errors.join("\n")}`);
  return parts.join("\n");
}

/** One McpServer per session; all state lives in `project` (shared, cached by the daemon). */
export function createSieveServer(project: Project): McpServer {
  const { db, sync, root, env } = project;

  function sendTracked(raw: number, out: string): string {
    recordSavings(db, raw, byteLen(out));
    return out;
  }

  /**
   * Small output passes through. Larger output is indexed, then replaced by intent hits, by its folded form when that
   * fits inline, or by a head/tail/error digest of the folded form.
   */
  function sieve(output: string, label: string, intent?: string): string {
    const raw = byteLen(output);
    const folded = raw >= FOLD_MIN_BYTES ? foldOutput(output) : null;
    const worthIt = folded !== null && foldIsWorthIt(output, folded);
    if (raw <= INLINE_LIMIT && !worthIt) return sendTracked(raw, output);
    const idx = indexContent(db, output, { label, kind: "exec" });
    const hits = intent ? search(db, intent, { sourceIds: [idx.sourceId], limit: 3 }) : [];
    if (!hits.length && worthIt && byteLen(folded.text) <= INLINE_LIMIT) {
      return sendTracked(
        raw,
        `${folded.text}\n[folded: ${folded.notes.join(", ")}; full output (${raw} bytes) indexed as ${idx.sourceId}, ` +
          `sieve_search({ queries: [...], source_id: "${idx.sourceId}" }) to dig deeper]`,
      );
    }
    const useFolded = !hits.length && worthIt;
    const body = hits.length ? formatHits(intent!, hits) : headTailSummary(useFolded ? folded.text : output);
    const note = useFolded ? ` Digest below is of the folded output (${folded.notes.join(", ")}).` : "";
    // Intent hits and head/tail can both miss the final "5 failed" line, which is what the caller needs most.
    const summary = summaryLines(output).filter((l) => !body.includes(l));
    const summaryPart = summary.length ? `\n--- summary ---\n${summary.join("\n")}` : "";
    return sendTracked(
      raw,
      `Output: ${raw} bytes, indexed as ${idx.sourceId} (${idx.chunks} chunks).${note}\n${body}${summaryPart}\n\n` +
        `Dig deeper: sieve_search({ queries: [...], source_id: "${idx.sourceId}" })`,
    );
  }

  const server = new McpServer(
    { name: "sieve", version: "0.1.0" },
    {
      instructions:
        "Prefer sieve_discover + one sieve_execute script over many separate tool calls: loop, filter and aggregate " +
        "inside the script and print only the answer. Large outputs are indexed automatically; query them with sieve_search. " +
        "Save durable facts (decisions, conventions, gotchas) with sieve_remember and check sieve_recall before re-investigating. " +
        "At the start of a session, sieve_resume summarizes the previous one.",
    },
  );

  // Journal every sieve tool call under the client's session: Claude Code sends its session id in _meta, so these rows
  // join the ones its hooks record; other clients get one session per connection.
  const connectionSession = `mcp-${crypto.randomUUID()}`;
  const sessionOf = (ctx: unknown) => {
    const id = (ctx as { mcpReq?: { _meta?: Record<string, unknown> } } | undefined)?.mcpReq?._meta?.["claudecode/sessionId"];
    return typeof id === "string" && id ? { id, agent: "claude-code" as const } : { id: connectionSession, agent: "mcp" as const };
  };
  const journalKeys: Record<string, (a: Record<string, any>) => string> = {
    sieve_discover: (a) => a.query,
    sieve_execute: (a) => executionLabel(a.language, a.code, a.intent),
    sieve_batch: (a) => a.commands.join("; "),
    sieve_index: (a) => a.url ?? a.path ?? a.label ?? "text",
    sieve_search: (a) => toQueries(a.queries).join(" | "),
    sieve_forget: (a) => toQueries(a.source_ids).join(" "),
    sieve_stats: () => "",
    sieve_remember: (a) => a.key,
    sieve_recall: (a) => a.query ?? "(recent)",
  };
  const register = compactToolSchemas(server).registerTool.bind(server);
  server.registerTool = ((name: string, config: unknown, cb: (args: any, ctx: any) => Promise<any>) =>
    register(name, config as never, (async (args: any, ctx: any) => {
      const result = await cb(args, ctx);
      const keyOf = journalKeys[name];
      if (keyOf) {
        try {
          const session = sessionOf(ctx);
          const out = (result?.content?.[0]?.text as string | undefined) ?? "";
          recordEvent(db, {
            sessionId: session.id,
            root,
            agent: session.agent,
            kind: name === "sieve_remember" ? "memory" : "tool",
            tool: name,
            key: redact(String(keyOf(args) ?? "")),
            ok: !result?.isError,
            body: truncateBytes(redact(out), EVENT_BODY_BYTES),
          });
        } catch {}
      }
      return result;
    }) as never)) as typeof server.registerTool;

  server.registerTool(
    "sieve_discover",
    {
      description:
        "Signatures and examples of the `sdk.*` helpers inside sieve_execute (http, REST/OpenAPI, GitHub, fs, git). A keyword query returns full signatures; 'all' lists names only.",
      inputSchema: z.object({ query: z.string().describe("Keywords, e.g. 'github issues' or 'grep'") }),
    },
    tool(({ query }: { query: string }) => discover(query)),
  );

  server.registerTool(
    "sieve_execute",
    {
      description:
        "Run TypeScript/JavaScript (`sdk` pre-imported), Python (standard library only, no sdk) or shell in the project root with a sanitized env. Print only what you need: output over 4 KB is indexed and summarized, and `intent` returns the matching parts.",
      inputSchema: z.object({
        language: z.enum(["typescript", "javascript", "python", "shell"]),
        code: z.string().min(1),
        intent: z.string().optional().describe("What you need from the output"),
        timeout_ms: z.number().int().positive().max(600_000).optional().describe(`Default ${DEFAULT_TIMEOUT_MS}`),
      }),
    },
    tool(async (args: { language: "typescript" | "javascript" | "python" | "shell"; code: string; intent?: string; timeout_ms?: number }) => {
      const timeout = args.timeout_ms ?? DEFAULT_TIMEOUT_MS;
      const result = await runCode(args.language, args.code, { root, env, timeoutMs: timeout });
      const output = formatRun(result, timeout);
      if (result.sdkBytes) recordSandbox(db, result.sdkBytes, byteLen(output));
      return sieve(output, executionLabel(args.language, args.code, args.intent), args.intent);
    }),
  );

  server.registerTool(
    "sieve_batch",
    {
      description:
        "Run several shell commands, index all their output and search it with `queries` in one call. Returns a status line per command and the matching snippets.",
      inputSchema: z.object({
        commands: z.array(z.string().min(1)).min(1),
        queries: queryInput.optional().describe("One query or a list"),
      }),
    },
    tool(async (args: { commands: string[]; queries?: string | string[] }) => {
      const { commands } = args;
      const queries = toQueries(args.queries);
      let raw = 0;
      const sourceIds: string[] = [];
      const status: string[] = [];
      for (const cmd of commands) {
        const result = await run(shellCommand(cmd, env), { root, env });
        const output = formatRun(result, DEFAULT_TIMEOUT_MS);
        raw += byteLen(output);
        const idx = indexContent(db, output, { label: `$ ${cmd}`, kind: "batch" });
        sourceIds.push(idx.sourceId);
        let line = `$ ${cmd}  ->  ${result.timedOut ? "timeout" : `exit ${result.exitCode}`}, ${byteLen(output)} bytes, ${idx.sourceId}`;
        if (result.timedOut || result.exitCode !== 0) {
          line += `\n${result.stderr.trim().split("\n").slice(-5).join("\n")}`;
        }
        status.push(line);
      }
      const hits = queries.length ? searchMany(db, queries, { sourceIds }) : "No queries given. Use sieve_search with the source ids above.";
      return sendTracked(raw, [...status, "", hits].join("\n"));
    }),
  );

  server.registerTool(
    "sieve_index",
    {
      description:
        "Index a URL (HTML becomes Markdown), a project file or text for sieve_search. Returns only the source_id and size.",
      inputSchema: z.object({
        url: z.string().url().optional(),
        path: z.string().optional().describe("File path inside the project root"),
        text: z.string().optional(),
        label: z.string().optional(),
        share_to_cloud: z.boolean().optional().describe("Also queue the indexed chunks for cloud sync"),
      }),
    },
    tool(async (args: { url?: string; path?: string; text?: string; label?: string; share_to_cloud?: boolean }) => {
      const { url, path, text: input } = args;
      let label = args.label;
      if ([url, path, input].filter((v) => v !== undefined).length !== 1) {
        throw new Error("Provide exactly one of url, path or text");
      }
      let content: string;
      let kind: string;
      let note = "";
      if (url) {
        const page = await safeFetch(url);
        const isHtml = /html/i.test(page.contentType) || /^\s*<(!doctype|html)/i.test(page.body);
        content = isHtml ? await htmlToMarkdown(page.body, page.url) : page.body;
        label ??= page.url;
        kind = "url";
        if (page.truncated) note = " (body truncated at 10 MB)";
      } else if (path) {
        const abs = resolveInRoot(path, root);
        if (isSecretFile(abs)) {
          throw new Error(`${path} is a .env file; sieve does not index those, so secrets never land in the search index`);
        }
        const body = await readFile(abs, "utf8");
        content = /\.html?$/i.test(abs) ? await htmlToMarkdown(body) : body;
        label ??= relative(root, abs);
        kind = "file";
      } else {
        content = input!;
        label ??= "text";
        kind = "text";
      }
      const idx = indexContent(db, content, { label, kind });
      const reused = idx.reused ? ", already indexed" : "";
      let shared = "";
      if (args.share_to_cloud) {
        const src = readSource(db, idx.sourceId)!;
        try {
          sync.enqueue("chunks", { source_id: idx.sourceId, label: src.label, kind: src.kind, chunks: src.chunks });
          shared = sync.isConfigured ? ", queued for cloud sync" : ", queued locally until SIEVE_CLOUD_URL is set";
        } catch (e) {
          shared = `, not shared (${e instanceof Error ? e.message : String(e)})`;
        }
      }
      return sendTracked(
        idx.bytes,
        `Indexed "${idx.label}" as ${idx.sourceId}: ${idx.chunks} chunks, ${idx.bytes} bytes${reused}${shared}${note}.`,
      );
    }),
  );

  server.registerTool(
    "sieve_search",
    {
      description:
        "Search indexed output, files, pages and memories, by words or exact symbols and paths. Snippets up to 800 bytes.",
      inputSchema: z.object({
        queries: queryInput.describe("One query or a list"),
        source_id: z.string().optional(),
        limit: z.number().int().min(1).max(50).default(5).describe("Hits per query"),
      }),
    },
    tool((args: { queries: string | string[]; source_id?: string; limit: number }) => {
      const { source_id, limit } = args;
      const queries = toQueries(args.queries);
      if (!queries.length) throw new Error("Pass queries (a string or a list of strings)");
      const sourceIds = source_id ? [source_id] : undefined;
      return sendTracked(0, searchMany(db, queries, { sourceIds, limit }));
    }),
  );

  server.registerTool(
    "sieve_forget",
    {
      description:
        "Remove indexed sources (command output, files, pages, text) from this project's index by source_id, e.g. something indexed by mistake. Memories are kept; copies already shared to the cloud stay there.",
      inputSchema: z.object({ source_ids: queryInput.describe("One source_id or a list") }),
    },
    tool((args: { source_ids: string | string[] }) => {
      const ids = toQueries(args.source_ids);
      if (!ids.length) throw new Error("Pass source_ids (a string or a list of strings)");
      const { removed, missing, memories } = forgetSources(db, ids);
      const parts: string[] = [];
      if (removed.length) parts.push(`Removed ${removed.join(", ")}.`);
      if (missing.length) parts.push(`Not in the index: ${missing.join(", ")}.`);
      if (memories.length) parts.push(`Kept ${memories.join(", ")}: memories are not removed by sieve_forget.`);
      return parts.join(" ");
    }),
  );

  server.registerTool(
    "sieve_stats",
    {
      description:
        "Bytes sieve kept out of the context: indexed tool output, and data scripts read through sdk but did not print.",
      inputSchema: z.object({}),
    },
    tool(() => {
      const s = getStats(db);
      const outputSaved = Math.max(0, s.raw - s.sent);
      const codeSaved = Math.max(0, s.sandboxProcessed - s.sandboxPrinted);
      // Without sieve the model would have seen the full outputs, and the sdk data instead of what scripts printed.
      const without = s.raw - s.sandboxPrinted + s.sandboxProcessed;
      const kept = outputSaved + codeSaved;
      const ratio = without > 0 ? kept / without : 0;
      const width = 30;
      const filled = Math.round(ratio * width);
      const fmt = (n: number) => n.toLocaleString("en-US");
      const row = (group: string, name: string, bytes: number) =>
        `${group.padEnd(13)} ${name.padEnd(12)} ${fmt(bytes).padStart(14)} bytes  ~${fmt(Math.round(bytes / 4))} tokens`;
      return [
        "sieve savings",
        row("output sieve", "intercepted", s.raw),
        row("", "sent", s.sent),
        row("code mode", "read by sdk", s.sandboxProcessed),
        row("", "printed", s.sandboxPrinted),
        row("kept out", "total", kept),
        `[${"#".repeat(filled)}${".".repeat(width - filled)}] ${(ratio * 100).toFixed(1)}% of what would have reached the context`,
        `index: ${fmt(s.sources)} sources, ${fmt(s.chunks)} chunks`,
        "counts what sieve can see: tool output, and data scripts read through sdk (not direct file reads, Python or shell, nor smaller tool lists)",
        "tokens are bytes / 4 and measure context size, not money: with prompt caching, repeated input is billed at a fraction of the price",
        formatSyncStatus(sync.status()),
      ].join("\n");
    }),
  );

  server.registerTool(
    "sieve_upgrade",
    {
      description:
        "Update every sieve integration on this machine (MCP configs, agent rules, hooks) to the running version and report whether a newer sieve exists. mode \"uninstall\" removes them.",
      inputSchema: z.object({
        mode: z.enum(["upgrade", "uninstall"]).default("upgrade"),
        pull: z.boolean().optional().describe("Also fast-forward the sieve checkout and reinstall dependencies when it is behind (clean checkouts only)"),
        purge_data: z.boolean().optional().describe("Uninstall only: also delete ~/.sieve, i.e. every project's index, memories and journal"),
      }),
    },
    tool((args: { mode: "upgrade" | "uninstall"; pull?: boolean; purge_data?: boolean }) =>
      runUpgrade({ project: root, mode: args.mode, pull: args.pull, purgeData: args.purge_data }),
    ),
  );

  server.registerTool(
    "sieve_resume",
    {
      description:
        "Digest (2 KB max) of a recorded session in this project: last request, open errors, changed files, decisions. Defaults to the previous session; seq shows one event in full.",
      inputSchema: z.object({
        session: z.string().optional().describe('"previous" (default), "current", or a session id or prefix from a summary'),
        seq: z.number().int().positive().optional().describe("Show one event in full"),
      }),
    },
    async (args: { session?: string; seq?: number }, ctx: unknown) => {
      if (args.seq) return text(describeEvent(db, args.seq) ?? `No event with seq ${args.seq}.`);
      const current = sessionOf(ctx).id;
      let target: string | null;
      if (!args.session || args.session === "previous") target = latestSession(db, root, current);
      else if (args.session === "current") target = current;
      else {
        target =
          db
            // A range instead of LIKE, so the lookup uses the session index instead of scanning the journal.
            .query<{ session_id: string }, [string]>(
              "SELECT session_id FROM session_events WHERE session_id >= ?1 AND session_id < ?1 || char(1114111) ORDER BY seq DESC LIMIT 1",
            )
            .get(args.session)?.session_id ?? null;
      }
      const summary = target ? summarizeSession(db, target) : null;
      return text(
        summary ??
          "No recorded session yet for this project. Claude Code records sessions automatically when the sieve session hooks are installed (sieve setup); other clients record their sieve tool calls.",
      );
    },
  );

  server.registerTool(
    "sieve_remember",
    {
      description:
        "Save or replace a durable note under `key`, found by sieve_recall and sieve_search. scope 'cloud' also syncs it (the default when cloud sync is set up).",
      inputSchema: z.object({
        key: z.string().min(1).max(200).describe("Stable identifier, e.g. 'deploy/staging-steps'. Reusing a key replaces it."),
        content: z.string().min(1).max(100_000),
        tags: z.array(z.string().min(1).max(50)).max(20).optional(),
        scope: z.enum(["local", "cloud"]).optional(),
      }),
    },
    tool((args: { key: string; content: string; tags?: string[]; scope?: "local" | "cloud" }) => {
      const scope = args.scope ?? (sync.isConfigured ? "cloud" : "local");
      const memory = upsertMemory(db, { key: args.key, content: args.content, tags: args.tags ?? [], scope })!;
      if (scope === "local") return `Remembered "${memory.key}" (local only).`;
      sync.enqueue("memory", memoryEvent(memory));
      const where = sync.isConfigured ? "queued for cloud sync" : "queued locally until cloud sync is set up (sieve login)";
      return `Remembered "${memory.key}" (cloud, ${where}).`;
    }),
  );

  server.registerTool(
    "sieve_recall",
    {
      description:
        "Find saved memories by query, or list recent ones without one. Pulls cloud updates first. Output max 2 KB.",
      inputSchema: z.object({
        query: z.string().optional(),
        limit: z.number().int().min(1).max(50).default(10),
      }),
    },
    tool(async ({ query, limit }: { query?: string; limit: number }) => {
      await sync.pull();
      return sendTracked(0, formatMemories(recallMemories(db, query, limit), query));
    }),
  );

  return server;
}
