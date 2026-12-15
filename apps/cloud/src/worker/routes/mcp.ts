import { requireMcpAuth } from "@better-auth/mcp";
import { localhostAllowedHostnames, validateHostHeader, validateOriginHeader } from "@modelcontextprotocol/server";
import { Hono, type MiddlewareHandler } from "hono";
import { KEY_PREFIX, type Principal, requireKey } from "@worker/auth/api-key";
import { createAuth, MCP_SCOPE, mcpResource, PROJECT_CLAIM, trustedOrigins } from "@worker/auth/better-auth";
import type { Db } from "@worker/db/d1";
import type { Env } from "@worker/env";
import type { AppEnv } from "@worker/lib/http";
import { handleMcp } from "@worker/lib/mcp-server";

/** Hostnames this Worker answers to: BETTER_AUTH_URL and TRUSTED_ORIGINS, plus localhost when running locally. */
export function allowedHostnames(env: Env): string[] {
  const hosts = trustedOrigins(env).map((origin) => new URL(origin).hostname);
  return hosts.some((h) => localhostAllowedHostnames().includes(h)) ? [...new Set([...hosts, ...localhostAllowedHostnames()])] : hosts;
}

/**
 * DNS-rebinding guard from the MCP SDK docs: createMcpHandler checks neither Host nor Origin. Runs before key
 * auth. A Request built from a URL (tests, some runtimes) has no Host header; on Workers the URL host is the Host.
 */
export const mcpHostGuard: MiddlewareHandler<AppEnv> = async (c, next) => {
  const hosts = allowedHostnames(c.env);
  const host = validateHostHeader(c.req.header("host") ?? new URL(c.req.url).host, hosts);
  const origin = host.ok ? validateOriginHeader(c.req.header("origin") ?? null, hosts) : host;
  if (!origin.ok) return c.json({ jsonrpc: "2.0", error: { code: -32000, message: origin.message }, id: null }, 403);
  await next();
};

/**
 * The project an OAuth access token was issued for, re-checked on every request: the user must still have
 * access to it and not be banned, as API keys are in authenticate().
 */
async function oauthPrincipal(db: Db, claims: Record<string, unknown>): Promise<Principal | null> {
  const { sub, azp } = claims;
  const projectId = claims[PROJECT_CLAIM];
  if (typeof sub !== "string" || typeof projectId !== "string") return null;
  const row = await db
    .prepare(
      `SELECT p.slug FROM project_access a
       JOIN projects p ON p.id = a.project_id
       JOIN "user" u ON u.id = a.user_id
       WHERE a.user_id = ? AND a.project_id = ? AND coalesce(u.banned, 0) = 0`,
    )
    .bind(sub, projectId)
    .first<{ slug: string }>();
  return row ? { keyId: `oauth:${String(azp)}`, projectId, projectSlug: row.slug, userId: sub } : null;
}

export const mcpRoutes = new Hono<AppEnv>();

// Project API keys (sk_sieve_...) keep the key path; any other caller is an OAuth client. A request without a
// token gets the RFC 9728 401 challenge that sends MCP clients to /.well-known/oauth-protected-resource.
mcpRoutes.post("/mcp", mcpHostGuard, async (c) => {
  if (/^Bearer\s+(\S+)$/i.exec(c.req.header("authorization") ?? "")?.[1]?.startsWith(KEY_PREFIX)) {
    await requireKey(c, async () => {});
    return handleMcp(c.req.raw, c.env.DB, c.get("who"));
  }
  const protectedHandler = requireMcpAuth(
    createAuth(c.env),
    async (req, claims) => {
      const who = await oauthPrincipal(c.env.DB, claims);
      if (!who) {
        const message = "This sign-in no longer has access to its project (removed from the project or its workspace, or the account is banned).";
        return Response.json({ jsonrpc: "2.0", error: { code: -32000, message }, id: null }, { status: 403 });
      }
      return handleMcp(req, c.env.DB, who);
    },
    { resource: mcpResource(c.env), requiredScopes: [MCP_SCOPE] },
  );
  return protectedHandler(c.req.raw);
});
mcpRoutes.on(["GET", "DELETE"], "/mcp", (c) => c.json({ error: "method not allowed: this MCP endpoint is stateless, use POST" }, 405));
