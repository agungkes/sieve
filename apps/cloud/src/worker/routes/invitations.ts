import { generateRandomString } from "better-auth/crypto";
import { type Context, Hono } from "hono";
import * as z from "zod/mini";
import { isAdmin, isOwner, projectsOf, workspaceById } from "@worker/db/workspaces";
import { type AppEnv, fail, parse, readJson, sameOrigin, session } from "@worker/lib/http";

const INVITE_TTL_MS = 48 * 3_600_000;

export const invitationRoutes = new Hono<AppEnv>();

/** Where a link leads: one project, or (projectId null) a whole workspace. `role` is the caller's role there. */
export type InviteTarget = { workspaceId: string; projectId: string | null; role: string };

const inviteSchema = z.object({
  email: z.string().check(z.trim(), z.maxLength(320), z.regex(/^\S+@\S+$/, "enter an email address")),
  role: z.enum(["member", "admin", "owner"]),
});

export async function createInvitation(c: Context<AppEnv>, target: InviteTarget) {
  if (!isAdmin(target.role)) throw fail(403, "only owners and admins can invite people");
  const { email, role } = parse(inviteSchema, await readJson(c));
  if (role === "owner" && !isOwner(target.role)) throw fail(403, "only owners can invite an owner");
  const now = Date.now();
  const id = generateRandomString(32, "a-z", "A-Z", "0-9");
  const expiresAt = new Date(now + INVITE_TTL_MS).toISOString();
  await c.env.DB.prepare(
    `INSERT INTO invitation (id, organizationId, project_id, email, role, status, expiresAt, createdAt, inviterId)
     VALUES (?, ?, ?, ?, ?, 'pending', ?, ?, ?)`,
  )
    .bind(id, target.workspaceId, target.projectId, email, role, expiresAt, new Date(now).toISOString(), c.get("user").id)
    .run();
  return c.json({ id, email, role, status: "pending", expiresAt }, 201);
}

/** Owners and admins: pending links, and who joined through which link (the invited email is only a label). */
export async function listInvitations(c: Context<AppEnv>, target: InviteTarget) {
  if (!isAdmin(target.role)) throw fail(403, "only owners and admins can see invitations");
  const { results } = await c.env.DB.prepare(
    `SELECT i.id, i.email, coalesce(i.role, 'member') AS role, i.status, i.expiresAt, i.accepted_at,
            i.accepted_by AS joined_id, u.name AS joined_name, u.email AS joined_email,
            CASE WHEN i.project_id IS NULL
                 THEN EXISTS (SELECT 1 FROM member m WHERE m.organizationId = i.organizationId AND m.userId = i.accepted_by)
                 ELSE EXISTS (SELECT 1 FROM project_members m WHERE m.project_id = i.project_id AND m.user_id = i.accepted_by) END AS active
     FROM invitation i LEFT JOIN "user" u ON u.id = i.accepted_by
     WHERE i.organizationId = ? AND i.project_id IS ? ORDER BY i.createdAt DESC LIMIT 200`,
  )
    .bind(target.workspaceId, target.projectId)
    .all<{ status: string; expiresAt: string; accepted_at: number | null; active: number }>();
  const now = new Date().toISOString();
  return c.json({
    pending: results.filter((i) => i.status === "pending" && i.expiresAt > now),
    joined: results.filter((i) => i.status === "accepted" && i.accepted_at).map((i) => ({ ...i, active: i.active === 1 })),
  });
}

type InvitationRow = { organizationId: string; project_id: string | null; status: string; expiresAt: string };
const invitationById = (c: Context<AppEnv>, id: string) =>
  c.env.DB.prepare("SELECT organizationId, project_id, status, expiresAt FROM invitation WHERE id = ?").bind(id).first<InvitationRow>();

/** What the invite page shows to anyone signed in who holds the link. */
invitationRoutes.get("/api/invitations/:id", session, async (c) => {
  const row = await c.env.DB.prepare(
    `SELECT i.email, coalesce(i.role, 'member') AS role, i.status, i.expiresAt, w.name AS workspace_name, p.name AS project_name,
            u.email AS inviter_email
     FROM invitation i JOIN organization w ON w.id = i.organizationId LEFT JOIN projects p ON p.id = i.project_id
     LEFT JOIN "user" u ON u.id = i.inviterId WHERE i.id = ?`,
  )
    .bind(c.req.param("id"))
    .first<{ status: string; expiresAt: string }>();
  if (!row) throw fail(404, "invitation not found");
  return c.json({ ...row, usable: row.status === "pending" && row.expiresAt > new Date().toISOString() });
});

/** Revokes a pending link; for owners and admins of the project or workspace it leads to. */
invitationRoutes.delete("/api/invitations/:id", session, sameOrigin, async (c) => {
  const id = c.req.param("id");
  const userId = c.get("user").id;
  const invite = await invitationById(c, id);
  const target = invite?.project_id
    ? (await projectsOf(c.env.DB, userId)).find((p) => p.id === invite.project_id)
    : invite && (await workspaceById(c.env.DB, userId, invite.organizationId));
  if (!target) throw fail(404, "invitation not found");
  if (!isAdmin(target.role)) throw fail(403, "only owners and admins can revoke invitations");
  await c.env.DB.prepare("UPDATE invitation SET status = 'canceled' WHERE id = ? AND status = 'pending'").bind(id).run();
  return c.json({ revoked: id });
});

/** Any signed-in holder of a pending, unexpired link joins with the invited role, once. */
invitationRoutes.post("/api/invitations/:id/accept", session, sameOrigin, async (c) => {
  const id = c.req.param("id");
  const user = c.get("user");
  const now = Date.now();
  const iso = new Date(now).toISOString();
  const claimed = "FROM invitation WHERE id = ? AND accepted_by = ? AND accepted_at = ?";
  // Claim and join in one batch; the WHERE clauses make a second accept (or a racing one) change nothing.
  await c.env.DB.batch([
    c.env.DB.prepare(
      `UPDATE invitation SET status = 'accepted', accepted_by = ?2, accepted_at = ?3
       WHERE id = ?1 AND status = 'pending' AND expiresAt > ?4
         AND NOT EXISTS (SELECT 1 FROM member m
                         WHERE invitation.project_id IS NULL AND m.organizationId = invitation.organizationId AND m.userId = ?2)
         AND NOT EXISTS (SELECT 1 FROM project_members m WHERE m.project_id = invitation.project_id AND m.user_id = ?2)`,
    ).bind(id, user.id, now, iso),
    c.env.DB.prepare(
      `INSERT INTO member (id, organizationId, userId, role, createdAt)
       SELECT ?, organizationId, accepted_by, coalesce(role, 'member'), ? ${claimed} AND project_id IS NULL`,
    ).bind(crypto.randomUUID(), iso, id, user.id, now),
    c.env.DB.prepare(
      `INSERT INTO project_members (project_id, user_id, role, created_at)
       SELECT project_id, accepted_by, coalesce(role, 'member'), ? ${claimed} AND project_id IS NOT NULL`,
    ).bind(iso, id, user.id, now),
  ]);
  // `slug` is null for a workspace link.
  const joined = await c.env.DB.prepare(
    `SELECT organizationId AS workspace_id, (SELECT slug FROM projects WHERE id = project_id) AS slug, coalesce(role, 'member') AS role ${claimed}`,
  )
    .bind(id, user.id, now)
    .first();
  if (joined) return c.json(joined);
  const invite = await invitationById(c, id);
  if (!invite) throw fail(404, "invitation not found");
  const already = invite.project_id
    ? await c.env.DB.prepare("SELECT 1 AS yes FROM project_members WHERE project_id = ? AND user_id = ?").bind(invite.project_id, user.id).first()
    : await workspaceById(c.env.DB, user.id, invite.organizationId);
  if (already) throw fail(409, `you are already a member of this ${invite.project_id ? "project" : "workspace"}`);
  if (invite.status !== "pending") throw fail(410, "this invite link was already used or has been revoked");
  throw fail(410, "this invite link has expired");
});
