import { createMcpHandler, McpServer } from "@modelcontextprotocol/server";
import {
  byteLen,
  type ChunksPayload,
  chunkMarkdown,
  formatHits,
  formatMemories,
  htmlToMarkdown,
  MAX_EVENT_PAYLOAD_BYTES,
} from "@agungkes/sieve-core";
// Classic zod: SDK v2 needs Standard Schema's ~standard.jsonSchema, which zod/mini omits, and bundles classic anyway.
import * as z from "zod";
import pkg from "@cloud/package.json";
import { type Principal, sha256Hex } from "@worker/auth/api-key";
import type { Db } from "@worker/db/d1";
import { safeFetch } from "./fetch";
import { findMemories, getSource, projectStats, searchShared, writeEvents } from "@worker/db/store";

const text = (t: string) => ({ content: [{ type: "text" as const, text: t }] });

/** Built per request by the handler factory, so every tool is bound to the API key's project. */
export function createMcpServer(db: Db, who: Principal): McpServer {
  const { projectId, projectSlug, userId } = who;
  const server = new McpServer(
    { name: "sieve", version: pkg.version },
    {
      instructions:
        `Remote sieve for project "${projectSlug}". Save durable facts (decisions, conventions, gotchas) with sieve_remember ` +
        "and check sieve_recall before re-investigating. Shared docs indexed by any teammate are searchable with sieve_search.",
    },
  );

  server.registerTool(
    "sieve_remember",
    {
      description:
        "Save or overwrite a durable note under `key` in the cloud project. Local sieve daemons pull it on their next sync.",
      inputSchema: z.object({
        key: z.string().min(1).max(200).describe("Stable identifier, e.g. 'deploy/staging-steps'. Reusing a key replaces it."),
        content: z.string().min(1).max(100_000),
        tags: z.array(z.string().min(1).max(50)).max(20).optional(),
      }),
    },
    async ({ key, content, tags }) => {
      const now = Date.now();
      await writeEvents(
        db,
        projectId,
        [{ id: crypto.randomUUID(), entity_type: "memory", payload: { key, content, tags: tags ?? [], updated_at: now }, created_at: now }],
        userId,
      );
      return text(`Remembered "${key}" (cloud, project ${projectSlug}).`);
    },
  );

  server.registerTool(
    "sieve_recall",
    {
      description: "Find saved memories by full-text query, or list the most recent ones when `query` is omitted. Output capped at 2 KB.",
      inputSchema: z.object({
        query: z.string().optional(),
        limit: z.number().int().min(1).max(50).default(10),
      }),
    },
    async ({ query, limit }) => text(formatMemories(await findMemories(db, projectId, query, limit), query)),
  );

  server.registerTool(
    "sieve_search",
    {
      description:
        "Search shared sources and memories with dual FTS5 (Porter for concepts, trigram for exact symbols/paths) fused by RRF. Snippets are capped at 800 bytes.",
      inputSchema: z.object({
        // `query` is accepted too because agents mix the two up (the local server does the same).
        queries: z.union([z.string().min(1), z.array(z.string().min(1))]).optional().describe("One query or a list (at most 10)"),
        query: z.union([z.string().min(1), z.array(z.string().min(1))]).optional().describe("Same as queries"),
        source_id: z.string().optional(),
        limit: z.number().int().min(1).max(50).default(5).describe("Hits per query"),
      }),
    },
    async ({ queries: many, query, source_id, limit }) => {
      const queries = [many ?? [], query ?? []].flat().map((q) => q.trim()).filter(Boolean);
      if (!queries.length) throw new Error("Pass queries (a string or a list of strings)");
      // 4 D1 queries per search at most; 10 keeps a call under the 50-query request limit.
      if (queries.length > 10) throw new Error("At most 10 queries per call");
      const sections = await Promise.all(
        queries.map(async (q) => formatHits(q, await searchShared(db, projectId, q, { sourceId: source_id, limit }))),
      );
      return text(sections.join("\n\n"));
    },
  );

  server.registerTool(
    "sieve_index",
    {
      description:
        "Index a URL (SSRF-guarded, HTML converted to Markdown) or raw text into the project's shared sources. Returns only source_id, chunk count and size; read it back with sieve_search.",
      inputSchema: z.object({
        url: z.url().optional(),
        text: z.string().optional(),
        label: z.string().max(500).optional(),
      }),
    },
    async (args) => {
      if ((args.url === undefined) === (args.text === undefined)) throw new Error("Provide exactly one of url or text");
      let content: string;
      let label: string;
      let note = "";
      if (args.url) {
        const page = await safeFetch(args.url);
        const isHtml = /html/i.test(page.contentType) || /^\s*<(!doctype|html)/i.test(page.body);
        content = isHtml ? await htmlToMarkdown(page.body, page.url) : page.body;
        label = args.label ?? page.url;
        if (page.truncated) note = " (body truncated at 10 MB)";
      } else {
        content = args.text!;
        label = args.label ?? "text";
      }
      const sourceId = `src_${(await sha256Hex(content)).slice(0, 12)}`;
      const bytes = byteLen(content);
      const existing = await getSource(db, projectId, sourceId);
      if (existing) return text(`Indexed as ${sourceId}: ${existing.source.chunk_count} chunks, ${bytes} bytes, already indexed.`);
      const chunks = chunkMarkdown(content);
      const payload: ChunksPayload = { source_id: sourceId, label, kind: args.url ? "url" : "text", chunks };
      const size = byteLen(JSON.stringify(payload));
      if (size > MAX_EVENT_PAYLOAD_BYTES) {
        throw new Error(
          `Too large to share: ${size} bytes after chunking, the limit is ${MAX_EVENT_PAYLOAD_BYTES}. Index a smaller page or split the text.`,
        );
      }
      const now = Date.now();
      await writeEvents(db, projectId, [{ id: crypto.randomUUID(), entity_type: "chunks", payload, created_at: now }], userId);
      return text(`Indexed as ${sourceId}: ${chunks.length} chunks, ${bytes} bytes${note}.`);
    },
  );

  server.registerTool(
    "sieve_stats",
    { description: "Counts for this cloud project: memories, shared sources and chunks, sync events.", inputSchema: z.object({}) },
    async () => {
      const s = await projectStats(db, projectId);
      const fmt = (n: number) => n.toLocaleString("en-US");
      return text(
        [
          `sieve cloud: project ${projectSlug}`,
          `memories: ${fmt(s.memories)}`,
          `shared: ${fmt(s.sources)} sources, ${fmt(s.chunks)} chunks`,
          `events: ${fmt(s.events)}`,
          `cloud sync: Connected (remote MCP), project ${projectSlug}`,
        ].join("\n"),
      );
    },
  );

  return server;
}

/** Serves 2026-07-28 clients and, statelessly, 2025-era ones; JSON responses only since no tool streams progress. */
export const handleMcp = (req: Request, db: Db, who: Principal): Promise<Response> =>
  createMcpHandler(() => createMcpServer(db, who), { responseMode: "json" }).fetch(req);
