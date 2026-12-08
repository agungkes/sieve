import { Hono } from "hono";
import { type AppEnv, fail, sameOrigin, session } from "@worker/lib/http";

export const invitationRoutes = new Hono<AppEnv>();

type InvitationRow = {
  id: string;
  organizationId: string;
  email: string;
  role: string | null;
  status: string;
  expiresAt: string;
  accepted_by: string | null;
};

/** What the invite page shows to anyone signed in who holds the link. */
invitationRoutes.get("/api/invitations/:id", session, async (c) => {
  const row = await c.env.DB.prepare(
    `SELECT i.email, coalesce(i.role, 'member') AS role, i.status, i.expiresAt, o.name AS organizationName, o.slug AS organizationSlug,
            u.email AS inviterEmail
     FROM invitation i JOIN organization o ON o.id = i.organizationId LEFT JOIN "user" u ON u.id = i.inviterId WHERE i.id = ?`,
  )
    .bind(c.req.param("id"))
    .first<{ status: string; expiresAt: string }>();
  if (!row) throw fail(404, "invitation not found");
  return c.json({ ...row, usable: row.status === "pending" && row.expiresAt > new Date().toISOString() });
});

/** Any signed-in holder of a pending, unexpired link joins with the invited role, once. */
invitationRoutes.post("/api/invitations/:id/accept", session, sameOrigin, async (c) => {
  const id = c.req.param("id");
  const user = c.get("user");
  const now = Date.now();
  const iso = new Date(now).toISOString();
  const memberId = crypto.randomUUID();
  // Claim and join in one batch; the WHERE clauses make a second accept (or a racing one) change nothing.
  await c.env.DB.batch([
    c.env.DB.prepare(
      `UPDATE invitation SET status = 'accepted', accepted_by = ?2, accepted_at = ?3
       WHERE id = ?1 AND status = 'pending' AND expiresAt > ?4
         AND NOT EXISTS (SELECT 1 FROM member m WHERE m.organizationId = invitation.organizationId AND m.userId = ?2)`,
    ).bind(id, user.id, now, iso),
    c.env.DB.prepare(
      `INSERT INTO member (id, organizationId, userId, role, createdAt)
       SELECT ?1, organizationId, ?2, coalesce(role, 'member'), ?3 FROM invitation WHERE id = ?4 AND accepted_by = ?2 AND accepted_at = ?5`,
    ).bind(memberId, user.id, iso, id, now),
  ]);
  const joined = await c.env.DB.prepare(
    "SELECT o.slug, m.role FROM member m JOIN organization o ON o.id = m.organizationId WHERE m.id = ?",
  )
    .bind(memberId)
    .first<{ slug: string; role: string }>();
  if (joined) return c.json(joined);
  const invite = await c.env.DB.prepare("SELECT * FROM invitation WHERE id = ?").bind(id).first<InvitationRow>();
  if (!invite) throw fail(404, "invitation not found");
  const already = await c.env.DB.prepare("SELECT 1 AS yes FROM member WHERE organizationId = ? AND userId = ?")
    .bind(invite.organizationId, user.id)
    .first();
  if (already) throw fail(409, "you are already a member of this project");
  if (invite.status !== "pending") throw fail(410, "this invite link was already used or has been revoked");
  throw fail(410, "this invite link has expired");
});
