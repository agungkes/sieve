import { Hono } from "hono";
import { createMiddleware } from "hono/factory";
import * as z from "zod/mini";
import { generateKey, sha256Hex } from "@worker/auth/api-key";
import { isSuperadmin } from "@worker/auth/better-auth";
import { findMemories, getSource, listSources, projectStats } from "@worker/db/store";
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
