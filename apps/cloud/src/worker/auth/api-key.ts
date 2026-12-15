import { createMiddleware } from "hono/factory";
import type { Db } from "@worker/db/d1";
import { type AppEnv, fail } from "@worker/lib/http";

export const KEY_PREFIX = "sk_sieve_";
const TOUCH_EVERY_MS = 5 * 60_000;

export async function sha256Hex(value: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/** Account keys share the sk_sieve_ prefix (so redaction catches them) but are never valid as project keys. */
export const ACCOUNT_KEY_PREFIX = `${KEY_PREFIX}acct_`;

/** 32 random bytes, base64url. The plaintext is shown once at creation; only its hash is stored. */
export function generateKey(prefix = KEY_PREFIX): string {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  return prefix + btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

export interface Principal {
  keyId: string;
  /** The stable key every data row uses. */
  projectId: string;
  /** What clients send as project_id / SIEVE_PROJECT_ID. */
  projectSlug: string;
  /** NULL for legacy keys created before accounts existed. */
  userId: string | null;
}

/**
 * Looks the key up by hash (no plaintext comparison anywhere) in one query that also requires the key's
 * user to still have access to the project and not be banned, so removal from the project or its workspace, or a
 * ban, cuts off their keys at once.
 */
export async function authenticate(db: Db, authorization: string | null): Promise<Principal | null> {
  const token = /^Bearer\s+(\S+)$/i.exec(authorization ?? "")?.[1];
  if (!token?.startsWith(KEY_PREFIX)) return null;
  const row = await db
    .prepare(
      `SELECT k.id, k.project_id, p.slug, k.user_id, k.last_used_at FROM api_keys k
       JOIN projects p ON p.id = k.project_id
       LEFT JOIN "user" u ON u.id = k.user_id
       WHERE k.key_hash = ? AND k.revoked_at IS NULL
         AND (k.user_id IS NULL OR (
           coalesce(u.banned, 0) = 0
           AND EXISTS (SELECT 1 FROM project_access a WHERE a.project_id = k.project_id AND a.user_id = k.user_id)))`,
    )
    .bind(await sha256Hex(token))
    .first<{ id: string; project_id: string; slug: string; user_id: string | null; last_used_at: number | null }>();
  if (!row) return null;
  const now = Date.now();
  // Throttled so a polling daemon costs one write per 5 minutes, not one per pull.
  if (!row.last_used_at || now - row.last_used_at > TOUCH_EVERY_MS) {
    await db.prepare("UPDATE api_keys SET last_used_at = ? WHERE id = ?").bind(now, row.id).run();
  }
  return { keyId: row.id, projectId: row.project_id, projectSlug: row.slug, userId: row.user_id };
}

// Attached per route rather than per prefix so unknown paths still answer 404 before any key check.
export const requireKey = createMiddleware<AppEnv>(async (c, next) => {
  const who = await authenticate(c.env.DB, c.req.header("authorization") ?? null);
  if (!who) throw fail(401, "missing, unknown or revoked API key");
  c.set("who", who);
  await next();
});

/** A project key for one user; returns the plaintext, which is never stored. */
export async function mintProjectKey(db: Db, projectId: string, userId: string, label: string): Promise<{ id: string; key: string }> {
  const key = generateKey();
  const id = `key_${crypto.randomUUID().replaceAll("-", "").slice(0, 12)}`;
  await db
    .prepare("INSERT INTO api_keys (id, key_hash, project_id, label, created_at, user_id) VALUES (?, ?, ?, ?, ?, ?)")
    .bind(id, await sha256Hex(key), projectId, label, Date.now(), userId)
    .run();
  return { id, key };
}

export interface AccountPrincipal {
  keyId: string;
  userId: string;
}

/** Account key lookup: unrevoked, and the user is not banned. */
export async function authenticateAccount(db: Db, authorization: string | null): Promise<AccountPrincipal | null> {
  const token = /^Bearer\s+(\S+)$/i.exec(authorization ?? "")?.[1];
  if (!token?.startsWith(ACCOUNT_KEY_PREFIX)) return null;
  const row = await db
    .prepare(
      `SELECT k.id, k.user_id, k.last_used_at FROM account_keys k JOIN "user" u ON u.id = k.user_id
       WHERE k.key_hash = ? AND k.revoked_at IS NULL AND coalesce(u.banned, 0) = 0`,
    )
    .bind(await sha256Hex(token))
    .first<{ id: string; user_id: string; last_used_at: number | null }>();
  if (!row) return null;
  const now = Date.now();
  if (!row.last_used_at || now - row.last_used_at > TOUCH_EVERY_MS) {
    await db.prepare("UPDATE account_keys SET last_used_at = ? WHERE id = ?").bind(now, row.id).run();
  }
  return { keyId: row.id, userId: row.user_id };
}
