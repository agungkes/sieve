import { Hono } from "hono";
import * as z from "zod/mini";
import { createAuth, signupPolicy } from "@worker/auth/better-auth";
import { type AppEnv, fail, parse, readJson, sameOrigin, session } from "@worker/lib/http";

/** better-auth's handler, with the routes this deployment must never expose answered as unknown URLs. */
export const authRoutes = new Hono<AppEnv>();

authRoutes.get("/api/signup-policy", (c) => c.json({ policy: signupPolicy(c.env) }));

// Never reachable over HTTP: the admin plugin's own routes (impersonation, role and password changes; super admin
// actions go through /api/admin), and invitation routes that trust the email or know no projects, replaced by ours.
for (const path of [
  "/api/auth/admin/*",
  "/api/auth/organization/invite-member",
  "/api/auth/organization/cancel-invitation",
  "/api/auth/organization/accept-invitation",
  "/api/auth/organization/reject-invitation",
  "/api/auth/organization/get-invitation",
  "/api/auth/organization/list-invitations",
  "/api/auth/organization/list-user-invitations",
  "/api/auth/organization/get-full-organization",
]) {
  authRoutes.all(path, (c) => c.notFound());
}
/** /oauth/project: the project the MCP client's token will serve. */
authRoutes.post("/api/oauth/project", session, sameOrigin, async (c) => {
  const { project_id } = parse(z.object({ project_id: z.string() }), await readJson(c));
  const access = await c.env.DB.prepare("SELECT 1 AS yes FROM project_access WHERE project_id = ? AND user_id = ?")
    .bind(project_id, c.get("user").id)
    .first();
  if (!access) throw fail(404, "project not found, or you have no access to it");
  const current = await createAuth(c.env).api.getSession({ headers: c.req.raw.headers });
  await c.env.DB.prepare("UPDATE session SET activeProjectId = ? WHERE id = ?").bind(project_id, current!.session.id).run();
  return c.json({ project_id });
});
authRoutes.on(["GET", "POST"], "/api/auth/*", (c) => createAuth(c.env).handler(c.req.raw));
// OAuth discovery for /mcp: RFC 8414 metadata at the issuer-inserted path (issuer = /api/auth) and RFC 9728
// protected resource metadata; better-auth's mcp plugin answers them outside its base path.
for (const path of ["/.well-known/oauth-authorization-server/*", "/.well-known/oauth-protected-resource", "/.well-known/oauth-protected-resource/*"]) {
  authRoutes.get(path, (c) => createAuth(c.env).handler(c.req.raw));
}
