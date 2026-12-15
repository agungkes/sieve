import { projectIdSchema } from "@agungkes/sieve-core";
import { type Context, Hono } from "hono";
import { createMiddleware } from "hono/factory";
import * as z from "zod/mini";
import { mintProjectKey } from "@worker/auth/api-key";
import { isSuperadmin } from "@worker/auth/better-auth";
import { deleteProject, findMemories, getSource, listSources, projectStats, searchShared } from "@worker/db/store";
import {
  createProject,
  ensurePersonalWorkspace,
  isAdmin,
  isOwner,
  type Project,
  projectBySlug,
  projectsOf,
  workspaceById,
  workspacesOf,
} from "@worker/db/workspaces";
import { type AppEnv, fail, parse, readJson, sameOrigin, session } from "@worker/lib/http";
import { createInvitation, type InviteTarget, listInvitations } from "./invitations";

// Console API: session cookie + access to the project, its own or through its workspace. :project is the slug.
const membership = createMiddleware<AppEnv>(async (c, next) => {
  const project = await projectBySlug(c.env.DB, c.get("user").id, c.req.param("project")!);
  if (!project) throw fail(404, "project not found, or you are not a member of it");
  c.set("project", project);
  await next();
});

export const projectRoutes = new Hono<AppEnv>();

projectRoutes.get("/api/projects", session, async (c) => {
  const { role, ...user } = c.get("user");
  const [projects, workspaces] = await Promise.all([projectsOf(c.env.DB, user.id), workspacesOf(c.env.DB, user.id)]);
  return c.json({ user: { ...user, superadmin: isSuperadmin(role) }, projects, workspaces });
});

/** Any member of a workspace can create projects in it; without `workspace_id` the project goes to their personal one. */
projectRoutes.post("/api/projects", session, sameOrigin, async (c) => {
  const userId = c.get("user").id;
  const name = z.string().check(z.trim(), z.minLength(1), z.maxLength(100));
  const body = parse(z.object({ name, slug: projectIdSchema, workspace_id: z.optional(z.string()) }), await readJson(c));
  const workspaceId = body.workspace_id ?? (await ensurePersonalWorkspace(c.env.DB, userId));
  if (!(await workspaceById(c.env.DB, userId, workspaceId))) throw fail(404, "workspace not found, or you are not a member of it");
  const project = await createProject(c.env.DB, userId, workspaceId, body.name, body.slug);
  if (!project) throw fail(409, `the project id "${body.slug}" is taken; pick another`);
  return c.json(project, 201);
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
    .bind(p.id, isAdmin(p.role) ? 1 : 0, c.get("user").id)
    .all();
  return c.json({ keys: results });
});

projects.post("/keys", async (c) => {
  const { label } = parse(z.object({ label: z.string().check(z.maxLength(100)) }), await readJson(c));
  const { id, key } = await mintProjectKey(c.env.DB, c.get("project").id, c.get("user").id, label.trim());
  return c.json({ id, label: label.trim(), key }, 201);
});

projects.delete("/keys/:id", async (c) => {
  const p = c.get("project");
  const key = await c.env.DB.prepare("SELECT user_id FROM api_keys WHERE id = ? AND project_id = ? AND revoked_at IS NULL")
    .bind(c.req.param("id"), p.id)
    .first<{ user_id: string | null }>();
  if (!key) throw fail(404, "key not found in this project");
  if (key.user_id !== c.get("user").id && !isAdmin(p.role)) throw fail(403, "only owners and admins can revoke other people's keys");
  await c.env.DB.prepare("UPDATE api_keys SET revoked_at = ? WHERE id = ?").bind(Date.now(), c.req.param("id")).run();
  return c.json({ revoked: c.req.param("id") });
});

const inviteTarget = (p: Project): InviteTarget => ({ workspaceId: p.workspace_id, projectId: p.id, role: p.role });
projects.get("/invitations", (c) => listInvitations(c, inviteTarget(c.get("project"))));
projects.post("/invitations", (c) => createInvitation(c, inviteTarget(c.get("project"))));

/** Everyone who can open the project. `project_role` is null for people who are here only through the workspace. */
projects.get("/members", async (c) => {
  const p = c.get("project");
  const { results } = await c.env.DB.prepare(
    `SELECT u.id AS user_id, u.name, u.email, a.role, d.role AS project_role, m.role AS workspace_role
     FROM project_access a JOIN "user" u ON u.id = a.user_id
     LEFT JOIN project_members d ON d.project_id = a.project_id AND d.user_id = a.user_id
     LEFT JOIN member m ON m.organizationId = ?2 AND m.userId = a.user_id
     WHERE a.project_id = ?1 ORDER BY d.role IS NULL, u.name`,
  )
    .bind(p.id, p.workspace_id)
    .all();
  return c.json({ members: results });
});

/** Admins manage members and admins, only owners touch owners, and everyone may remove themselves. */
async function requireManageable(c: Context<AppEnv>, userId: string) {
  const p = c.get("project");
  const row = await c.env.DB.prepare("SELECT role FROM project_members WHERE project_id = ? AND user_id = ?").bind(p.id, userId).first<{ role: string }>();
  if (!row) throw fail(404, "this person was not added to the project itself; people from the workspace are managed there");
  if (userId !== c.get("user").id && (!isAdmin(p.role) || (isOwner(row.role) && !isOwner(p.role)))) {
    throw fail(403, "your role does not let you change this member");
  }
}

projects.patch("/members/:user", async (c) => {
  const p = c.get("project");
  const { role } = parse(z.object({ role: z.enum(["member", "admin", "owner"]) }), await readJson(c));
  if (!isAdmin(p.role) || (role === "owner" && !isOwner(p.role))) throw fail(403, "your role does not let you give this role");
  await requireManageable(c, c.req.param("user"));
  await c.env.DB.prepare("UPDATE project_members SET role = ? WHERE project_id = ? AND user_id = ?").bind(role, p.id, c.req.param("user")).run();
  return c.json({ user_id: c.req.param("user"), role });
});

/** Removes someone from the project, or leaves it (your own id). Access through the workspace stays. */
projects.delete("/members/:user", async (c) => {
  await requireManageable(c, c.req.param("user"));
  await c.env.DB.prepare("DELETE FROM project_members WHERE project_id = ? AND user_id = ?").bind(c.get("project").id, c.req.param("user")).run();
  return c.json({ removed: c.req.param("user") });
});

/**
 * Moves the project to another workspace: everyone there gains access, and people who had it only through the old
 * workspace lose it. Needs an owner or admin of the current workspace, so a member cannot take a team project away.
 */
projects.post("/move", async (c) => {
  const p = c.get("project");
  const { workspace_id } = parse(z.object({ workspace_id: z.string() }), await readJson(c));
  const userId = c.get("user").id;
  const [from, to] = await Promise.all([workspaceById(c.env.DB, userId, p.workspace_id), workspaceById(c.env.DB, userId, workspace_id)]);
  if (!from || !isAdmin(from.role)) throw fail(403, "only owners and admins of the project's workspace can move it");
  if (!to) throw fail(404, "workspace not found, or you are not a member of it");
  await c.env.DB.batch([
    c.env.DB.prepare("UPDATE projects SET workspace_id = ? WHERE id = ?").bind(to.id, p.id),
    c.env.DB.prepare("UPDATE invitation SET organizationId = ? WHERE project_id = ?").bind(to.id, p.id),
  ]);
  return c.json({ slug: p.slug, workspace_id: to.id });
});

projects.delete("/", async (c) => {
  const p = c.get("project");
  if (!isOwner(p.role)) throw fail(403, "only owners can delete a project");
  const { confirm } = parse(z.object({ confirm: z.string() }), await readJson(c));
  if (confirm !== p.slug) throw fail(400, "type the project id exactly to confirm");
  await deleteProject(c.env.DB, p.id);
  return c.json({ deleted: p.slug });
});

projectRoutes.route("/api/projects/:project", projects);
