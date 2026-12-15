import type { Db } from "./d1";

/** A project as one user sees it: their effective role, and the workspace it is in. */
export type Project = { id: string; slug: string; name: string; role: string; workspace_id: string; workspace_name: string };
export type Workspace = { id: string; slug: string; name: string; role: string };

export const isOwner = (role: string) => role.split(",").includes("owner");
export const isAdmin = (role: string) => isOwner(role) || role.split(",").includes("admin");

/** The workspace a user gets for projects created without naming one. Migration 0012 builds the same id. */
export const personalWorkspaceId = (userId: string) => `personal_${userId}`;

// Slugs are global; a random suffix keeps one person's "api" from blocking another's.
export const slugFor = (name: string, fallback: string) => {
  const base = name.toLowerCase().replace(/[^a-z0-9_.-]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 80) || fallback;
  const suffix = [...crypto.getRandomValues(new Uint8Array(6))].map((b) => "abcdefghijklmnopqrstuvwxyz0123456789"[b % 36]).join("");
  return `${base}-${suffix}`;
};

const PROJECTS = `SELECT p.id, p.slug, p.name, a.role, p.workspace_id, w.name AS workspace_name
  FROM project_access a JOIN projects p ON p.id = a.project_id JOIN organization w ON w.id = p.workspace_id
  WHERE a.user_id = ?`;

/** Every project the user can open, through the project itself or its workspace. */
export async function projectsOf(db: Db, userId: string): Promise<Project[]> {
  return (await db.prepare(`${PROJECTS} ORDER BY w.name, p.name`).bind(userId).all<Project>()).results;
}

export const projectBySlug = (db: Db, userId: string, slug: string) =>
  db.prepare(`${PROJECTS} AND p.slug = ?`).bind(userId, slug).first<Project>();

const WORKSPACES = "SELECT o.id, o.slug, o.name, m.role FROM member m JOIN organization o ON o.id = m.organizationId WHERE m.userId = ?";

/** The workspaces the user belongs to, not those of projects they were invited to directly. */
export async function workspacesOf(db: Db, userId: string): Promise<Workspace[]> {
  return (await db.prepare(`${WORKSPACES} ORDER BY o.name`).bind(userId).all<Workspace>()).results;
}

export const workspaceById = (db: Db, userId: string, id: string) =>
  db.prepare(`${WORKSPACES} AND o.id = ?`).bind(userId, id).first<Workspace>();

/** Creates the user's personal workspace on first use. Does nothing once it exists, even if they have left it. */
export async function ensurePersonalWorkspace(db: Db, userId: string): Promise<string> {
  const id = personalWorkspaceId(userId);
  const now = new Date().toISOString();
  const slug = slugFor("", "ws");
  await db.batch([
    db
      .prepare(`INSERT INTO organization (id, name, slug, createdAt) SELECT ?, name || ?, ?, ? FROM "user" WHERE id = ? ON CONFLICT DO NOTHING`)
      .bind(id, "'s workspace", slug, now, userId),
    // The random slug proves this call created the workspace, so someone who left it is not added back.
    db
      .prepare("INSERT INTO member (id, organizationId, userId, role, createdAt) SELECT ?, id, ?, 'owner', ? FROM organization WHERE id = ? AND slug = ?")
      .bind(crypto.randomUUID(), userId, now, id, slug),
  ]);
  return id;
}

/** Creates a project owned by `userId`, who must be in the workspace; null when they are not or the slug is taken. */
export async function createProject(db: Db, userId: string, workspaceId: string, name: string, slug: string): Promise<Project | null> {
  const id = crypto.randomUUID();
  const now = new Date().toISOString();
  await db.batch([
    db
      .prepare(
        `INSERT INTO projects (id, workspace_id, slug, name, created_at)
         SELECT ?, organizationId, ?, ?, ? FROM member WHERE organizationId = ? AND userId = ? LIMIT 1 ON CONFLICT (slug) DO NOTHING`,
      )
      .bind(id, slug, name, now, workspaceId, userId),
    db
      .prepare("INSERT INTO project_members (project_id, user_id, role, created_at) SELECT id, ?, 'owner', ? FROM projects WHERE id = ?")
      .bind(userId, now, id),
  ]);
  return db.prepare(`${PROJECTS} AND p.id = ?`).bind(userId, id).first<Project>();
}
