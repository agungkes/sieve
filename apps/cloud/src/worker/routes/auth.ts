import { Hono } from "hono";
import { createAuth, signupPolicy } from "@worker/auth/better-auth";
import type { AppEnv } from "@worker/lib/http";

/** better-auth's handler, with the routes this deployment must never expose answered as unknown URLs. */
export const authRoutes = new Hono<AppEnv>();

authRoutes.get("/api/signup-policy", (c) => c.json({ policy: signupPolicy(c.env) }));

// Never reachable over HTTP: the admin plugin's own routes (impersonation, role and password changes; super admin
// actions go through /api/admin), and invitation routes that trust the email, replaced by /api/invitations.
for (const path of [
  "/api/auth/admin/*",
  "/api/auth/organization/accept-invitation",
  "/api/auth/organization/reject-invitation",
  "/api/auth/organization/get-invitation",
  "/api/auth/organization/list-invitations",
  "/api/auth/organization/list-user-invitations",
  "/api/auth/organization/get-full-organization",
]) {
  authRoutes.all(path, (c) => c.notFound());
}
authRoutes.on(["GET", "POST"], "/api/auth/*", (c) => createAuth(c.env).handler(c.req.raw));
