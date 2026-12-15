import { projectIdSchema } from "@agungkes/sieve-core";
import { Hono } from "hono";
import { createMiddleware } from "hono/factory";
import * as z from "zod/mini";
import { ACCOUNT_KEY_PREFIX, authenticateAccount, generateKey, mintProjectKey, sha256Hex } from "@worker/auth/api-key";
import type { Db } from "@worker/db/d1";
import {
  createProject,
  ensurePersonalWorkspace,
  isOwner,
  personalWorkspaceId,
  type Project,
  projectsOf,
  slugFor,
  type Workspace,
  workspacesOf,
} from "@worker/db/workspaces";
import { type AppEnv, fail, parse, readJson, sameOrigin, session } from "@worker/lib/http";

const labelSchema = z.string().check(z.minLength(1), z.maxLength(100));

const requireAccountKey = createMiddleware<AppEnv>(async (c, next) => {
  const account = await authenticateAccount(c.env.DB, c.req.header("authorization") ?? null);
  if (!account) throw fail(401, "missing, unknown or revoked account key; run sieve login");
  c.set("account", account);
  await next();
});

/**
 * Account keys: what `sieve login` stores. Created with the short-lived session from the device flow (or from the
 * console), managed in the console's Profile page, and used by the CLI for whoami and `sieve link`.
 */
export const accountRoutes = new Hono<AppEnv>();

accountRoutes.get("/api/account-keys", session, async (c) => {
  const { results } = await c.env.DB.prepare(
    "SELECT id, label, created_at, last_used_at FROM account_keys WHERE user_id = ? AND revoked_at IS NULL ORDER BY created_at DESC",
  )
    .bind(c.get("user").id)
    .all();
  return c.json({ keys: results });
});

accountRoutes.post("/api/account-keys", session, sameOrigin, async (c) => {
  const { label } = parse(z.object({ label: labelSchema }), await readJson(c));
  const key = generateKey(ACCOUNT_KEY_PREFIX);
  const id = `acct_${crypto.randomUUID().replaceAll("-", "").slice(0, 12)}`;
  await c.env.DB.prepare("INSERT INTO account_keys (id, key_hash, user_id, label, created_at) VALUES (?, ?, ?, ?, ?)")
    .bind(id, await sha256Hex(key), c.get("user").id, label.trim(), Date.now())
    .run();
  return c.json({ id, label: label.trim(), key }, 201);
});

accountRoutes.delete("/api/account-keys/:id", session, sameOrigin, async (c) => {
  const res = (await c.env.DB.prepare("UPDATE account_keys SET revoked_at = ? WHERE id = ? AND user_id = ? AND revoked_at IS NULL")
    .bind(Date.now(), c.req.param("id"), c.get("user").id)
    .run()) as { meta: { changes: number } };
  if (!res.meta.changes) throw fail(404, "key not found");
  return c.json({ revoked: c.req.param("id") });
});

/** `sieve whoami`. */
accountRoutes.get("/v1/account", requireAccountKey, async (c) => {
  const { userId } = c.get("account");
  const user = await c.env.DB.prepare(`SELECT id, name, email FROM "user" WHERE id = ?`).bind(userId).first();
  const projects = (await projectsOf(c.env.DB, userId)).map(({ slug, name, role, workspace_name }) => ({ slug, name, role, workspace: workspace_name }));
  return c.json({ user, projects });
});

const linkSchema = z.object({
  repo_id: z.optional(projectIdSchema),
  slug: z.optional(projectIdSchema),
  name: z.optional(labelSchema),
  label: labelSchema,
  workspace: z.optional(labelSchema),
  ask_workspace: z.optional(z.boolean()),
});

/** `--workspace`: "personal", or the id or name of a workspace the user belongs to. */
async function pickWorkspace(db: Db, userId: string, mine: Workspace[], wanted: string): Promise<string> {
  if (wanted === "personal") return ensurePersonalWorkspace(db, userId);
  const byId = mine.find((w) => w.slug === wanted || w.id === wanted);
  if (byId) return byId.id;
  const named = mine.filter((w) => w.name.toLowerCase() === wanted.toLowerCase());
  if (named.length > 1) throw fail(400, `several workspaces are named "${wanted}"; use one of these ids: ${named.map((w) => w.slug).join(", ")}`);
  if (!named[0]) throw fail(404, `you are not in a workspace "${wanted}"`);
  return named[0].id;
}

/**
 * `sieve link`, scoped to the user: with `repo_id`, joins a project of theirs linked from that repo (their own
 * first) or creates a new one they own, so teammates share it and everyone else gets their own. With `slug`, joins
 * that project if they can open it, or creates it if the slug is free. Returns a new project key.
 *
 * A new project goes to `workspace`. Without one it goes to the personal workspace, so a CLI from before workspaces
 * never shares a repo with a team by accident; a newer CLI sends `ask_workspace` and gets the choices as a 409.
 */
accountRoutes.post("/v1/account/projects", requireAccountKey, async (c) => {
  const body = parse(linkSchema, await readJson(c));
  if (!body.repo_id === !body.slug) throw fail(400, "send exactly one of repo_id or slug");
  const db = c.env.DB;
  const { userId } = c.get("account");
  const workspaces = await workspacesOf(db, userId);
  const workspaceId = body.workspace === undefined ? undefined : await pickWorkspace(db, userId, workspaces, body.workspace);
  const mine = await projectsOf(db, userId);
  let project: Project | null | undefined;
  if (body.repo_id) {
    const { results } = await db.prepare("SELECT project_id FROM project_repos WHERE repo_id = ?").bind(body.repo_id).all<{ project_id: string }>();
    const linked = mine.filter((p) => results.some((r) => r.project_id === p.id) && (!workspaceId || p.workspace_id === workspaceId));
    project = linked.find((p) => isOwner(p.role)) ?? linked[0];
  } else {
    project = mine.find((p) => p.slug === body.slug);
    if (!project && (await db.prepare("SELECT 1 AS yes FROM projects WHERE slug = ?").bind(body.slug).first())) {
      throw fail(403, `project "${body.slug}" belongs to someone else; ask one of its owners for an invite link`);
    }
    if (project && workspaceId && project.workspace_id !== workspaceId) {
      throw fail(409, `project "${project.slug}" is in the workspace "${project.workspace_name}"; move it in the console first`);
    }
  }
  let created = false;
  if (!project) {
    const personal = personalWorkspaceId(userId);
    const teams = workspaces.filter((w) => w.id !== personal).map(({ slug, name }) => ({ slug, name }));
    if (!workspaceId && body.ask_workspace && teams.length) {
      const own = { slug: "personal", name: workspaces.find((w) => w.id === personal)?.name ?? "Personal workspace" };
      return c.json({ error: "choose a workspace for the new project", workspaces: [own, ...teams] }, 409);
    }
    const name = body.name ?? body.slug ?? body.repo_id!;
    const target = workspaceId ?? (await ensurePersonalWorkspace(db, userId));
    project = await createProject(db, userId, target, name, body.slug ?? slugFor(name, "project"));
    if (!project) throw fail(409, "the project could not be created; name a workspace you belong to");
    created = true;
  }
  if (body.repo_id) {
    await db.prepare("INSERT INTO project_repos (project_id, repo_id) VALUES (?, ?) ON CONFLICT (project_id) DO NOTHING")
      .bind(project.id, body.repo_id)
      .run();
  }
  const { id, key } = await mintProjectKey(db, project.id, userId, body.label.trim());
  const { slug, name, role, workspace_name: workspace } = project;
  return c.json({ created, project: { slug, name, role, workspace }, key_id: id, key }, created ? 201 : 200);
});

/** `sieve logout`: an account key revokes itself. */
accountRoutes.delete("/v1/account/key", requireAccountKey, async (c) => {
  const { keyId } = c.get("account");
  await c.env.DB.prepare("UPDATE account_keys SET revoked_at = ? WHERE id = ?").bind(Date.now(), keyId).run();
  return c.json({ revoked: keyId });
});
