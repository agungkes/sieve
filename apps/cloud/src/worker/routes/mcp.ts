import { localhostAllowedHostnames, validateHostHeader, validateOriginHeader } from "@modelcontextprotocol/server";
import { Hono, type MiddlewareHandler } from "hono";
import { requireKey } from "@worker/auth/api-key";
import { trustedOrigins } from "@worker/auth/better-auth";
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

export const mcpRoutes = new Hono<AppEnv>();

mcpRoutes.post("/mcp", mcpHostGuard, requireKey, (c) => handleMcp(c.req.raw, c.env.DB, c.get("who")));
mcpRoutes.on(["GET", "DELETE"], "/mcp", (c) => c.json({ error: "method not allowed: this MCP endpoint is stateless, use POST" }, 405));
