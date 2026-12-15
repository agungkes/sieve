import {
  MAX_PULL_EVENTS,
  PATHS,
  type PullResponse,
  pushRequestSchema,
  reportRequestSchema,
  type SearchResult,
  searchRequestSchema,
  type SyncEvent,
} from "@agungkes/sieve-core";
import { Hono } from "hono";
import { type Principal, requireKey } from "@worker/auth/api-key";
import { findMemories, writeEvents, writeReport } from "@worker/db/store";
import { type AppEnv, fail, parse, readJson } from "@worker/lib/http";

const MAX_PULL_RESPONSE_BYTES = 8 * 1024 * 1024;

/** Clients send the slug (SIEVE_PROJECT_ID); the internal project id is accepted too so a slug rename never strands data. */
function assertProject(requested: string | null | undefined, who: Principal): void {
  if (requested && requested !== who.projectSlug && requested !== who.projectId) throw fail(403, `this API key is not valid for project "${requested}"`);
}

export const syncRoutes = new Hono<AppEnv>();

syncRoutes.post(PATHS.push, requireKey, async (c) => {
  const who = c.get("who");
  const body = parse(pushRequestSchema, await readJson(c));
  assertProject(body.project_id, who);
  await writeEvents(c.env.DB, who.projectId, body.events, who.userId);
  return c.json({ accepted: body.events.length });
});

syncRoutes.get(PATHS.pull, requireKey, async (c) => {
  const who = c.get("who");
  assertProject(c.req.query("project_id"), who);
  const since = Number(c.req.query("since") ?? "0");
  if (!Number.isSafeInteger(since) || since < 0) throw fail(400, "since must be a cursor from a previous pull");
  const { results } = await c.env.DB.prepare(
    `SELECT seq, id, entity_type, payload, created_at FROM events
     WHERE project_id = ? AND seq > ? ORDER BY seq LIMIT ?`,
  )
    .bind(who.projectId, since, MAX_PULL_EVENTS)
    .all<{ seq: number; id: string; entity_type: SyncEvent["entity_type"]; payload: string; created_at: number }>();

  const events: SyncEvent[] = [];
  let cursor = since;
  let bytes = 0;
  for (const row of results) {
    bytes += row.payload.length;
    if (events.length && bytes > MAX_PULL_RESPONSE_BYTES) break;
    events.push({ id: row.id, entity_type: row.entity_type, payload: JSON.parse(row.payload), created_at: row.created_at });
    cursor = row.seq;
  }
  const body: PullResponse = {
    events,
    cursor: String(cursor),
    has_more: events.length < results.length || results.length === MAX_PULL_EVENTS,
  };
  return c.json(body);
});

syncRoutes.post(PATHS.search, requireKey, async (c) => {
  const who = c.get("who");
  const body = parse(searchRequestSchema, await readJson(c));
  assertProject(body.project_id, who);
  const rows = await findMemories(c.env.DB, who.projectId, body.query, body.limit);
  const results: SearchResult[] = rows.map((r) => ({ key: r.key, content: r.content, tags: r.tags, score: -r.rank }));
  return c.json({ results });
});

syncRoutes.post(PATHS.report, requireKey, async (c) => {
  const who = c.get("who");
  const body = parse(reportRequestSchema, await readJson(c));
  assertProject(body.project_id, who);
  if (!who.userId) throw fail(403, "this API key belongs to no user; create a new key in the console to report usage");
  await writeReport(c.env.DB, who.projectId, who.userId, body);
  return c.json({ accepted: { usage: body.usage.length, sessions: body.sessions.length } });
});

/** `sieve logout`: a key revokes itself. */
syncRoutes.delete("/v1/key", requireKey, async (c) => {
  const who = c.get("who");
  await c.env.DB.prepare("UPDATE api_keys SET revoked_at = ? WHERE id = ?").bind(Date.now(), who.keyId).run();
  return c.json({ revoked: who.keyId });
});
