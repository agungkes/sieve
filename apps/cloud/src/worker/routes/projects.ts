import { Hono } from "hono";
import { createMiddleware } from "hono/factory";
import * as z from "zod/mini";
import { generateKey, sha256Hex } from "@worker/auth/api-key";
import { isSuperadmin } from "@worker/auth/better-auth";
import { findMemories, getSource, listSources, projectStats, searchShared } from "@worker/db/store";
import { type AppEnv, fail, type Project, parse, readJson, sameOrigin, session } from "@worker/lib/http";

// Console API: session cookie + project membership. :project is the organization slug.
const membership = createMiddleware<AppEnv>(async (c, next) => {
  const project = await c.env.DB.prepare(
    `SELECT o.id, o.slug, o.name, m.role FROM organization o
     JOIN member m ON m.organizationId = o.id AND m.userId = ? WHERE o.slug = ?`,
  )
    .bind(c.get("user").id, c.req.param("project"))
    .first<Project>();
  if (!project) throw fail(404, "project not found, or you are not a member of it");
  c.set("project", project);
  await next();
});

const isAdmin = (p: Project) => p.role.split(",").some((r) => r === "owner" || r === "admin");

export const projectRoutes = new Hono<AppEnv>();

projectRoutes.get("/api/projects", session, async (c) => {
  const { results } = await c.env.DB.prepare(
    `SELECT o.id, o.slug, o.name, m.role FROM member m JOIN organization o ON o.id = m.organizationId
     WHERE m.userId = ? ORDER BY o.name`,
  )
    .bind(c.get("user").id)
    .all<Project>();
  const { role, ...user } = c.get("user");
  return c.json({ user: { ...user, superadmin: isSuperadmin(role) }, projects: results });
});

const projects = new Hono<AppEnv>();
projects.use(session, sameOrigin, membership);

projects.get("/stats", async (c) => {
  const p = c.get("project");
  return c.json({ project_id: p.slug, name: p.name, role: p.role, ...(await projectStats(c.env.DB, p.id)) });
});
projects.get("/memories", async (c) => {
  const limit = Math.min(Math.max(Number(c.req.query("limit")) || 50, 1), 100);
  const memories = await findMemories(c.env.DB, c.get("project").id, c.req.query("q"), limit);
  return c.json({ memories: memories.map(({ rank: _, ...m }) => m) });
});
const clampInt = (raw: string | undefined, fallback: number, min: number, max: number) =>
  Math.min(Math.max(Math.trunc(Number(raw)) || fallback, min), max);

/** Usage reported by members' local servers: daily totals for the project, and per-member totals, over `days` days. */
projects.get("/usage", async (c) => {
  const p = c.get("project");
  const days = clampInt(c.req.query("days"), 30, 1, 365);
  const since = new Date(Date.now() - (days - 1) * 86_400_000).toISOString().slice(0, 10);
  const totals = `sum(output_raw) AS output_raw, sum(output_sent) AS output_sent, sum(sdk_read) AS sdk_read,
                  sum(sdk_printed) AS sdk_printed, sum(calls) AS calls`;
  const [daily, members] = await Promise.all([
    c.env.DB.prepare(`SELECT day, ${totals} FROM usage_daily WHERE project_id = ? AND day >= ? GROUP BY day ORDER BY day`).bind(p.id, since).all(),
    c.env.DB.prepare(
      `SELECT u.user_id, (SELECT name FROM "user" WHERE id = u.user_id) AS name, ${totals},
              count(DISTINCT u.machine_id) AS machines, max(u.day) AS last_day
       FROM usage_daily u WHERE u.project_id = ? AND u.day >= ? GROUP BY u.user_id ORDER BY sum(u.output_raw + u.sdk_read) DESC`,
    ).bind(p.id, since).all(),
  ]);
  return c.json({ since, days: daily.results, members: members.results });
});

const sessionTitle = (digest: string) => /^now: (.*)$/m.exec(digest)?.[1] ?? "";

/** Sessions are private: everyone, owners included, sees only the sessions their own keys reported. */
projects.get("/sessions", async (c) => {
  const { results } = await c.env.DB.prepare(
    `SELECT id, agent, machine_id, started_at, ended_at, events, digest FROM sessions
     WHERE project_id = ? AND user_id = ? ORDER BY ended_at DESC LIMIT ?`,
  )
    .bind(c.get("project").id, c.get("user").id, clampInt(c.req.query("limit"), 50, 1, 200))
    .all<{ id: string; agent: string; machine_id: string; started_at: number; ended_at: number; events: number; digest: string }>();
  return c.json({ sessions: results.map(({ digest, ...s }) => ({ ...s, title: sessionTitle(digest) })) });
});
projects.get("/sessions/:id", async (c) => {
  const row = await c.env.DB.prepare(
    "SELECT id, agent, machine_id, started_at, ended_at, events, digest FROM sessions WHERE project_id = ? AND user_id = ? AND id = ?",
  )
    .bind(c.get("project").id, c.get("user").id, c.req.param("id"))
    .first();
  if (!row) throw fail(404, "session not found");
  return c.json(row);
});

/** Recent pushes to the project: which memory or source changed, and who pushed it. Payloads are not returned. */
projects.get("/activity", async (c) => {
  const { results } = await c.env.DB.prepare(
    `SELECT e.seq, e.entity_type, e.received_at, (SELECT name FROM "user" WHERE id = e.author_id) AS author,
            CASE e.entity_type WHEN 'memory' THEN json_extract(e.payload, '$.key') ELSE json_extract(e.payload, '$.label') END AS label,
            json_extract(e.payload, '$.source_id') AS source_id
     FROM events e WHERE e.project_id = ? ORDER BY e.seq DESC LIMIT ?`,
  )
    .bind(c.get("project").id, clampInt(c.req.query("limit"), 50, 1, 200))
    .all();
  return c.json({ events: results });
});

/** One box for everything shared in the project: memories and indexed sources. */
projects.get("/search", async (c) => {
  const q = c.req.query("q")?.trim();
  if (!q) throw fail(400, "q is required");
  if (q.length > 500) throw fail(400, "q is longer than 500 characters");
  const p = c.get("project");
  const [memories, hits] = await Promise.all([
    findMemories(c.env.DB, p.id, q, 10),
    searchShared(c.env.DB, p.id, q, { limit: 10 }),
  ]);
  return c.json({ memories: memories.map(({ rank: _, ...m }) => m), hits });
});

projects.get("/sources", async (c) => c.json({ sources: await listSources(c.env.DB, c.get("project").id) }));
projects.get("/sources/:id", async (c) => {
  const found = await getSource(c.env.DB, c.get("project").id, c.req.param("id"));
  if (!found) throw fail(404, "source not found in this project");
  return c.json(found);
});

/** Members see their own keys; owners and admins see every key in the project, legacy keys included. */
projects.get("/keys", async (c) => {
  const p = c.get("project");
  const { results } = await c.env.DB.prepare(
    `SELECT k.id, k.label, k.created_at, k.last_used_at, k.user_id, u.name AS user_name, u.email AS user_email
     FROM api_keys k LEFT JOIN "user" u ON u.id = k.user_id
     WHERE k.project_id = ?1 AND k.revoked_at IS NULL AND (?2 OR k.user_id = ?3)
     ORDER BY k.created_at DESC`,
  )
    .bind(p.id, isAdmin(p) ? 1 : 0, c.get("user").id)
    .all();
  return c.json({ keys: results });
});

projects.post("/keys", async (c) => {
  const { label } = parse(z.object({ label: z.string().check(z.maxLength(100)) }), await readJson(c));
  const key = generateKey();
  const id = `key_${crypto.randomUUID().replaceAll("-", "").slice(0, 12)}`;
  await c.env.DB.prepare(
    "INSERT INTO api_keys (id, key_hash, project_id, label, created_at, user_id) VALUES (?, ?, ?, ?, ?, ?)",
  )
    .bind(id, await sha256Hex(key), c.get("project").id, label.trim(), Date.now(), c.get("user").id)
    .run();
  return c.json({ id, label: label.trim(), key }, 201);
});

projects.delete("/keys/:id", async (c) => {
  const p = c.get("project");
  const key = await c.env.DB.prepare("SELECT user_id FROM api_keys WHERE id = ? AND project_id = ? AND revoked_at IS NULL")
    .bind(c.req.param("id"), p.id)
    .first<{ user_id: string | null }>();
  if (!key) throw fail(404, "key not found in this project");
  if (key.user_id !== c.get("user").id && !isAdmin(p)) throw fail(403, "only owners and admins can revoke other people's keys");
  await c.env.DB.prepare("UPDATE api_keys SET revoked_at = ? WHERE id = ?").bind(Date.now(), c.req.param("id")).run();
  return c.json({ revoked: c.req.param("id") });
});

/** Owners and admins: pending links, and who joined through which link (the invited email is only a label). */
projects.get("/invitations", async (c) => {
  const p = c.get("project");
  if (!isAdmin(p)) throw fail(403, "only owners and admins can see invitations");
  const { results } = await c.env.DB.prepare(
    `SELECT i.id, i.email, coalesce(i.role, 'member') AS role, i.status, i.expiresAt, i.accepted_at,
            u.name AS joined_name, u.email AS joined_email, m.id AS member_id
     FROM invitation i LEFT JOIN "user" u ON u.id = i.accepted_by
     LEFT JOIN member m ON m.organizationId = i.organizationId AND m.userId = i.accepted_by
     WHERE i.organizationId = ? ORDER BY i.createdAt DESC LIMIT 200`,
  )
    .bind(p.id)
    .all<{ status: string; expiresAt: string; accepted_at: number | null }>();
  const now = new Date().toISOString();
  return c.json({
    pending: results.filter((i) => i.status === "pending" && i.expiresAt > now),
    joined: results.filter((i) => i.status === "accepted" && i.accepted_at),
  });
});

projectRoutes.route("/api/projects/:project", projects);
