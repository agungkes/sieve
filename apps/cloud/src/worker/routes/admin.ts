import { type Context, Hono } from "hono";
import { createMiddleware } from "hono/factory";
import * as z from "zod/mini";
import { createAuth, isSuperadmin } from "@worker/auth/better-auth";
import { type AppEnv, currentUser, fail, parse, readJson, sameOrigin } from "@worker/lib/http";
import { deleteProjectData } from "@worker/db/store";

/**
 * Platform super admin: metadata only. Nothing here may return project content (memory or chunk text,
 * event payloads, key labels or hashes); test/admin.test.ts walks every response to enforce that.
 */

// Same body as any unknown route, so the admin area's existence is not advertised to other users.
export const superadminPage = createMiddleware<AppEnv>(async (c, next) => {
  const user = await currentUser(c);
  if (!user || !isSuperadmin(user.role)) return c.json({ error: "not found" }, 404);
  c.set("user", user);
  await next();
});

export const adminApi = new Hono<AppEnv>();
adminApi.use(superadminPage, sameOrigin);

const audit = (c: Context<AppEnv>, action: string, type: string, id: string, label: string, reason: string | null = null) =>
  c.env.DB.prepare(
    `INSERT INTO admin_audit (actor_id, actor_email, action, target_type, target_id, target_label, reason, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
  ).bind(c.get("user").id, c.get("user").email, action, type, id, label, reason, Date.now());

adminApi.get("/users", async (c) => {
  const { results } = await c.env.DB.prepare(
    `SELECT u.id, u.name, u.email, u.createdAt AS created_at, u.role, coalesce(u.banned, 0) AS banned, u.banReason AS ban_reason,
            (SELECT max(updatedAt) FROM session s WHERE s.userId = u.id) AS session_seen,
            (SELECT max(last_used_at) FROM api_keys k WHERE k.user_id = u.id) AS key_seen,
            (SELECT count(*) FROM member m WHERE m.userId = u.id AND (',' || m.role || ',') LIKE '%,owner,%') AS owned,
            (SELECT count(*) FROM member m WHERE m.userId = u.id) AS joined
     FROM "user" u ORDER BY u.createdAt DESC LIMIT 500`,
  ).all<{ role: string | null; banned: number; session_seen: string | null; key_seen: number | null }>();
  return c.json({
    users: results.map(({ session_seen, key_seen, role, banned, ...u }) => ({
      ...u,
      superadmin: isSuperadmin(role),
      banned: banned === 1,
      last_seen: Math.max(session_seen ? new Date(session_seen).getTime() : 0, key_seen ?? 0) || null,
    })),
  });
});

async function targetUser(c: Context<AppEnv>, id: string) {
  const user = await c.env.DB.prepare('SELECT id, email, role FROM "user" WHERE id = ?').bind(id).first<{ id: string; email: string; role: string | null }>();
  if (!user) throw fail(404, "user not found");
  return user;
}

adminApi.post("/users/:id/ban", async (c) => {
  const { reason } = parse(z.object({ reason: z.string().check(z.minLength(1), z.maxLength(300)) }), await readJson(c));
  const target = await targetUser(c, c.req.param("id"));
  if (target.id === c.get("user").id) throw fail(400, "you cannot ban yourself");
  if (isSuperadmin(target.role)) throw fail(400, "revoke this user's super admin role with the CLI before banning them");
  await createAuth(c.env).api.banUser({ body: { userId: target.id, banReason: reason }, headers: c.req.raw.headers });
  await audit(c, "user.ban", "user", target.id, target.email, reason).run();
  return c.json({ banned: target.id });
});

adminApi.post("/users/:id/unban", async (c) => {
  const target = await targetUser(c, c.req.param("id"));
  await createAuth(c.env).api.unbanUser({ body: { userId: target.id }, headers: c.req.raw.headers });
  await audit(c, "user.unban", "user", target.id, target.email).run();
  return c.json({ unbanned: target.id });
});

adminApi.post("/users/:id/revoke-sessions", async (c) => {
  const target = await targetUser(c, c.req.param("id"));
  await createAuth(c.env).api.revokeUserSessions({ body: { userId: target.id }, headers: c.req.raw.headers });
  await audit(c, "user.revoke_sessions", "user", target.id, target.email).run();
  return c.json({ revoked: target.id });
});

adminApi.get("/projects", async (c) => {
  const { results } = await c.env.DB.prepare(
    `SELECT o.id, o.name, o.slug, o.createdAt AS created_at,
            (SELECT json_group_array(json_object('name', u.name, 'email', u.email)) FROM member m JOIN "user" u ON u.id = m.userId
              WHERE m.organizationId = o.id AND (',' || m.role || ',') LIKE '%,owner,%') AS owners,
            (SELECT count(*) FROM member WHERE organizationId = o.id) AS members,
            (SELECT count(*) FROM memories WHERE project_id = o.id) AS memories,
            (SELECT count(*) FROM shared_sources WHERE project_id = o.id) AS sources,
            (SELECT count(*) FROM shared_chunks WHERE project_id = o.id) AS chunks,
            (SELECT count(*) FROM api_keys WHERE project_id = o.id AND revoked_at IS NULL) AS keys,
            (SELECT count(*) FROM events WHERE project_id = o.id) AS events,
            max(coalesce((SELECT max(received_at) FROM events WHERE project_id = o.id), 0),
                coalesce((SELECT max(last_used_at) FROM api_keys WHERE project_id = o.id), 0)) AS last_activity
     FROM organization o ORDER BY o.createdAt DESC LIMIT 500`,
  ).all<{ owners: string; last_activity: number }>();
  return c.json({ projects: results.map((p) => ({ ...p, owners: JSON.parse(p.owners), last_activity: p.last_activity || null })) });
});

adminApi.delete("/projects/:id", async (c) => {
  const { confirm } = parse(z.object({ confirm: z.string() }), await readJson(c));
  const project = await c.env.DB.prepare("SELECT id, slug FROM organization WHERE id = ?").bind(c.req.param("id")).first<{ id: string; slug: string }>();
  if (!project) throw fail(404, "project not found");
  if (confirm !== project.slug) throw fail(400, "type the project id exactly to confirm");
  await deleteProjectData(c.env.DB, project.id);
  await c.env.DB.batch([
    c.env.DB.prepare("DELETE FROM invitation WHERE organizationId = ?").bind(project.id),
    c.env.DB.prepare("DELETE FROM member WHERE organizationId = ?").bind(project.id),
    c.env.DB.prepare("DELETE FROM organization WHERE id = ?").bind(project.id),
    audit(c, "project.delete", "project", project.id, project.slug),
  ]);
  return c.json({ deleted: project.id });
});

adminApi.get("/audit", async (c) => {
  const { results } = await c.env.DB.prepare(
    "SELECT id, actor_email, action, target_type, target_label, reason, created_at FROM admin_audit ORDER BY id DESC LIMIT 200",
  ).all();
  return c.json({ entries: results });
});
