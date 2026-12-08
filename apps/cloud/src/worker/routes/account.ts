import { projectIdSchema } from "@agungkes/sieve-core";
import { Hono } from "hono";
import { createMiddleware } from "hono/factory";
import * as z from "zod/mini";
import { ACCOUNT_KEY_PREFIX, authenticateAccount, generateKey, mintProjectKey, sha256Hex } from "@worker/auth/api-key";
import { createAuth } from "@worker/auth/better-auth";
import { type AppEnv, fail, type Project, parse, readJson, sameOrigin, session } from "@worker/lib/http";

const labelSchema = z.string().check(z.minLength(1), z.maxLength(100));

const requireAccountKey = createMiddleware<AppEnv>(async (c, next) => {
  const account = await authenticateAccount(c.env.DB, c.req.header("authorization") ?? null);
  if (!account) throw fail(401, "missing, unknown or revoked account key; run sieve login");
  c.set("account", account);
  await next();
});

const projectsOf = async (db: AppEnv["Bindings"]["DB"], userId: string) =>
  (
    await db
      .prepare(`SELECT o.id, o.slug, o.name, m.role FROM member m JOIN organization o ON o.id = m.organizationId WHERE m.userId = ? ORDER BY o.name`)
      .bind(userId)
      .all<Project>()
  ).results;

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
  const projects = (await projectsOf(c.env.DB, userId)).map(({ slug, name, role }) => ({ slug, name, role }));
  return c.json({ user, projects });
});

/**
 * `sieve link`: joins the project with this slug if the user is a member, creates it (user as owner) if nobody has
 * it yet, and refuses if it belongs to others. Either way it returns a new project key for this machine.
 */
accountRoutes.post("/v1/account/projects", requireAccountKey, async (c) => {
  const body = parse(z.object({ slug: projectIdSchema, name: z.optional(labelSchema), label: labelSchema }), await readJson(c));
  const { userId } = c.get("account");
  let project = (await projectsOf(c.env.DB, userId)).find((p) => p.slug === body.slug);
  let created = false;
  if (!project) {
    const taken = await c.env.DB.prepare("SELECT 1 FROM organization WHERE slug = ?").bind(body.slug).first();
    if (taken) throw fail(403, `project "${body.slug}" already exists and you are not a member; ask one of its owners for an invite link`);
    const org = await createAuth(c.env).api.createOrganization({ body: { name: body.name ?? body.slug, slug: body.slug, userId } });
    if (!org) throw fail(409, "the project could not be created");
    project = { id: org.id, slug: org.slug, name: org.name, role: "owner" };
    created = true;
  }
  const { id, key } = await mintProjectKey(c.env.DB, project.id, userId, body.label.trim());
  return c.json({ created, project: { slug: project.slug, name: project.name, role: project.role }, key_id: id, key }, created ? 201 : 200);
});

/** `sieve logout`: an account key revokes itself. */
accountRoutes.delete("/v1/account/key", requireAccountKey, async (c) => {
  const { keyId } = c.get("account");
  await c.env.DB.prepare("UPDATE account_keys SET revoked_at = ? WHERE id = ?").bind(Date.now(), keyId).run();
  return c.json({ revoked: keyId });
});
