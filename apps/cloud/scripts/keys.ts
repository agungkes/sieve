#!/usr/bin/env bun
/**
 * Emergency key tools and the legacy-project claim, through `wrangler d1 execute` (no admin HTTP endpoint).
 * Keys are created in the console now.
 *
 *   bun run keys list [--local]
 *   bun run keys revoke <key_id> [--local]
 *   bun run keys claim <project_slug> <email> [--local]
 *   bun run keys superadmin grant|revoke <email> [--local]
 *   bun run keys superadmin list [--local]
 */
import { projectIdSchema } from "@agungkes/sieve-core";
import { parseArgs } from "node:util";

// wrangler's --command takes no bind parameters, so every interpolated value is validated against a strict pattern first.
function safe(value: string, pattern: RegExp, name: string): string {
  if (!pattern.test(value)) throw new Error(`invalid ${name}: ${JSON.stringify(value)}`);
  return value;
}

export const listSql = () =>
  `SELECT k.id, p.slug, k.label, k.created_at, k.last_used_at, k.revoked_at, u.email
   FROM api_keys k LEFT JOIN projects p ON p.id = k.project_id LEFT JOIN "user" u ON u.id = k.user_id
   ORDER BY k.created_at`;

export const revokeSql = (id: string, now: number) =>
  `UPDATE api_keys SET revoked_at = ${now} WHERE id = '${safe(id, /^key_[0-9a-f]{12}$/, "key id")}' AND revoked_at IS NULL`;

const safeEmail = (email: string) => safe(email, /^[^\s'"\\;@]{1,200}@[^\s'"\\;@]{1,200}$/, "email");

/**
 * Puts a project from before accounts, which is in no workspace yet, into an existing user's personal workspace.
 * Three statements: the workspace and its owner if the user has none, then the project. The last one returns a row
 * when it changed something.
 */
export function claimSql(slug: string, email: string, now: Date): [string, string, string] {
  const s = projectIdSchema.parse(slug);
  const e = safeEmail(email);
  const claimable = `lower(u.email) = lower('${e}') AND EXISTS (SELECT 1 FROM projects WHERE slug = '${s}' AND workspace_id IS NULL)`;
  return [
    `INSERT INTO organization (id, name, slug, createdAt)
     SELECT 'personal_' || u.id, u.name || '''s workspace', 'ws-' || lower(hex(randomblob(6))), '${now.toISOString()}'
     FROM "user" u WHERE ${claimable} ON CONFLICT (id) DO NOTHING`,
    `INSERT INTO member (id, organizationId, userId, role, createdAt)
     SELECT lower(hex(randomblob(16))), o.id, u.id, 'owner', '${now.toISOString()}'
     FROM "user" u JOIN organization o ON o.id = 'personal_' || u.id
     WHERE ${claimable} AND NOT EXISTS (SELECT 1 FROM member m WHERE m.organizationId = o.id)`,
    `UPDATE projects SET workspace_id = (SELECT 'personal_' || id FROM "user" WHERE lower(email) = lower('${e}'))
     WHERE slug = '${s}' AND workspace_id IS NULL AND EXISTS (SELECT 1 FROM "user" WHERE lower(email) = lower('${e}'))
     RETURNING id, workspace_id`,
  ];
}

/**
 * Super admin is granted only here, never from an email address or an HTTP route: sign-up is open and emails are
 * not verified, so anyone can register any address. Two statements: the role change and its audit entry.
 */
export function superadminSql(action: "grant" | "revoke", email: string, now: number): [string, string] {
  const e = safeEmail(email);
  return [
    `UPDATE "user" SET role = '${action === "grant" ? "superadmin" : "user"}' WHERE lower(email) = lower('${e}') RETURNING email`,
    `INSERT INTO admin_audit (actor_id, actor_email, action, target_type, target_id, target_label, created_at)
     SELECT 'cli', 'CLI (wrangler)', 'superadmin.${action}', 'user', id, email, ${now} FROM "user" WHERE lower(email) = lower('${e}')`,
  ];
}

export const superadminListSql = () =>
  `SELECT email, name FROM "user" WHERE (',' || coalesce(role, '') || ',') LIKE '%,superadmin,%' ORDER BY email`;

async function d1<T>(sql: string, local: boolean): Promise<T[]> {
  const proc = Bun.spawn(["bunx", "wrangler", "d1", "execute", "sieve", local ? "--local" : "--remote", "--json", "--command", sql], {
    cwd: `${import.meta.dir}/..`,
    stdout: "pipe",
    stderr: "inherit",
  });
  const [out, code] = await Promise.all([new Response(proc.stdout).text(), proc.exited]);
  if (code !== 0) throw new Error(`wrangler exited with ${code}`);
  return (JSON.parse(out) as Array<{ results: T[] }>).flatMap((r) => r.results);
}

if (import.meta.main) {
  const { values, positionals } = parseArgs({
    args: Bun.argv.slice(2),
    allowPositionals: true,
    options: { local: { type: "boolean", default: false } },
  });
  const local = values.local!;
  const [command, arg, arg2] = positionals;
  const day = (ms: number | null) => (ms ? new Date(ms).toISOString().slice(0, 16) : "-");

  if (command === "list") {
    type Row = { id: string; slug: string | null; label: string; created_at: number; last_used_at: number | null; revoked_at: number | null; email: string | null };
    const rows = await d1<Row>(listSql(), local);
    for (const r of rows) {
      const state = r.revoked_at ? `revoked ${day(r.revoked_at)}` : `last used ${day(r.last_used_at)}`;
      console.log(`${r.id}  ${(r.slug ?? "?").padEnd(24)} ${(r.email ?? "legacy key").padEnd(28)} ${state.padEnd(28)} ${r.label}`);
    }
    if (!rows.length) console.log("No keys yet. Members create keys in the console.");
  } else if (command === "revoke" && arg) {
    await d1(revokeSql(arg, Date.now()), local);
    console.log(`Revoked ${arg} (if it was active).`);
  } else if (command === "claim" && arg && arg2) {
    const rows = await d1(claimSql(arg, arg2, new Date()).join(";\n"), local);
    if (rows.length) console.log(`${arg2} now has "${arg}" in their personal workspace. Sign in to the console to move it or invite the rest of the team.`);
    else {
      console.error(`Nothing changed: "${arg}" does not exist, is already in a workspace, or no account uses ${arg2}. The user must sign up first.`);
      process.exit(1);
    }
  } else if (command === "superadmin" && arg === "list") {
    const rows = await d1<{ email: string; name: string }>(superadminListSql(), local);
    for (const r of rows) console.log(`${r.email}  ${r.name}`);
    if (!rows.length) console.log("No super admins. Grant one with: bun run keys superadmin grant <email>");
  } else if (command === "superadmin" && (arg === "grant" || arg === "revoke") && arg2) {
    const rows = await d1<{ email: string }>(superadminSql(arg, arg2, Date.now()).join(";\n"), local);
    if (rows.length) console.log(arg === "grant" ? `${arg2} is now a super admin.` : `${arg2} is no longer a super admin.`);
    else {
      console.error(`No account uses ${arg2}. The person must sign up first.`);
      process.exit(1);
    }
  } else {
    console.error(
      "usage: bun run keys list | revoke <key_id> | claim <project_slug> <email> | superadmin grant|revoke <email> | superadmin list   (add --local for the dev database)",
    );
    process.exit(1);
  }
}
