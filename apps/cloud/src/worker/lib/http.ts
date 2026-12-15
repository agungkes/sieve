import type { Context } from "hono";
import { createMiddleware } from "hono/factory";
import { HTTPException } from "hono/http-exception";
import * as z from "zod/mini";
import type { AccountPrincipal, Principal } from "@worker/auth/api-key";
import { createAuth, trustedOrigins } from "@worker/auth/better-auth";
import type { Project, Workspace } from "@worker/db/workspaces";
import type { Env } from "@worker/env";

const MAX_BODY_BYTES = 32 * 1024 * 1024;

export type SessionUser = { id: string; name: string; email: string; role: string | null };
export type AppEnv = {
  Bindings: Env;
  Variables: { who: Principal; account: AccountPrincipal; user: SessionUser; project: Project; workspace: Workspace };
};

export const fail = (status: 400 | 401 | 403 | 404 | 405 | 409 | 410 | 413, message: string) => new HTTPException(status, { message });

export async function readJson(c: Context): Promise<unknown> {
  if (Number(c.req.header("content-length") ?? 0) > MAX_BODY_BYTES) throw fail(413, "request body too large");
  try {
    return await c.req.json();
  } catch {
    throw fail(400, "body must be JSON");
  }
}

export function parse<T>(schema: z.core.$ZodType<T>, data: unknown): T {
  const result = z.safeParse(schema, data);
  if (!result.success) throw fail(400, z.prettifyError(result.error));
  return result.data;
}

export async function currentUser(c: Context<AppEnv>): Promise<SessionUser | null> {
  const found = await createAuth(c.env).api.getSession({ headers: c.req.raw.headers });
  if (!found) return null;
  const { id, name, email, role } = found.user as typeof found.user & { role?: string | null };
  return { id, name, email, role: role ?? null };
}

export const session = createMiddleware<AppEnv>(async (c, next) => {
  const user = await currentUser(c);
  if (!user) throw fail(401, "sign in first");
  c.set("user", user);
  await next();
});

// SameSite=Lax already blocks most cross-site posts; the Origin check closes the rest for our own routes.
// A bearer request without cookies (sieve login's session token) cannot be forged by a browser, so it needs no Origin.
export const sameOrigin = createMiddleware<AppEnv>(async (c, next) => {
  const bearerOnly = /^Bearer\s/i.test(c.req.header("authorization") ?? "") && !c.req.header("cookie");
  if (c.req.method !== "GET" && !bearerOnly && !trustedOrigins(c.env).includes(c.req.header("origin") ?? "")) {
    throw fail(403, "cross-origin request refused");
  }
  await next();
});
