-- Workspaces: a better-auth organization is now a workspace, and projects live one level below it. Every project
-- keeps the id and slug it had as an organization, so data rows, API keys, OAuth tokens and linked clients stay valid.
CREATE TABLE projects (
  id TEXT PRIMARY KEY,
  -- NULL only for a project from before accounts that nobody has claimed (`bun run keys claim`).
  workspace_id TEXT REFERENCES organization (id),
  slug TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE INDEX projects_workspace ON projects (workspace_id);

-- People with access to one project: whoever created it, and whoever was invited to it directly.
CREATE TABLE project_members (
  project_id TEXT NOT NULL REFERENCES projects (id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES "user" (id) ON DELETE CASCADE,
  role TEXT NOT NULL CHECK (role IN ('owner', 'admin', 'member')),
  created_at TEXT NOT NULL,
  PRIMARY KEY (project_id, user_id)
);
CREATE INDEX project_members_user ON project_members (user_id);

INSERT INTO projects (id, slug, name, created_at) SELECT id, slug, name, createdAt FROM organization;
INSERT INTO project_members (project_id, user_id, role, created_at)
SELECT organizationId, userId,
       CASE WHEN ',' || role || ',' LIKE '%,owner,%' THEN 'owner' WHEN ',' || role || ',' LIKE '%,admin,%' THEN 'admin' ELSE 'member' END,
       createdAt
FROM member WHERE true
ON CONFLICT DO NOTHING;

-- Each project moves into the personal workspace of its first owner. Nobody else joins that workspace, so this
-- gives no one access to a project they could not open before. The id is the one personalWorkspaceId() builds.
CREATE TABLE workspace_moves AS
SELECT p.id AS project_id,
       (SELECT m.user_id FROM project_members m WHERE m.project_id = p.id ORDER BY m.role = 'owner' DESC, m.created_at, m.user_id LIMIT 1) AS user_id
FROM projects p;
INSERT INTO organization (id, name, slug, createdAt)
SELECT 'personal_' || u.id, u.name || '''s workspace', 'ws-' || lower(hex(randomblob(6))), strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
FROM "user" u WHERE u.id IN (SELECT user_id FROM workspace_moves);
INSERT INTO member (id, organizationId, userId, role, createdAt)
SELECT lower(hex(randomblob(16))), 'personal_' || u.id, u.id, 'owner', strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
FROM "user" u WHERE u.id IN (SELECT user_id FROM workspace_moves);
UPDATE projects SET workspace_id = (SELECT 'personal_' || w.user_id FROM workspace_moves w WHERE w.project_id = projects.id);

-- An invitation with a project_id opens that project only; without one it opens the whole workspace.
ALTER TABLE invitation ADD COLUMN project_id TEXT REFERENCES projects (id) ON DELETE CASCADE;
UPDATE invitation SET project_id = organizationId, organizationId = (SELECT workspace_id FROM projects p WHERE p.id = invitation.organizationId)
WHERE (SELECT workspace_id FROM projects p WHERE p.id = invitation.organizationId) IS NOT NULL;

-- The organizations that were projects. Their member rows were copied above and go with them.
DELETE FROM organization WHERE id IN (SELECT project_id FROM workspace_moves);
DROP TABLE workspace_moves;

-- The project picked for a remote MCP sign-in (activeOrganizationId held it while projects were organizations).
ALTER TABLE session ADD COLUMN activeProjectId TEXT;
UPDATE session SET activeProjectId = activeOrganizationId, activeOrganizationId = NULL;

-- Who may open which project, and as what. Every permission check reads this view: access comes from the project
-- itself or from its workspace, and the higher role wins. Written without GROUP BY, which would keep SQLite from
-- using the indexes when a query asks for one user or one project.
CREATE VIEW project_access (project_id, user_id, role) AS
SELECT p.id, m.userId,
       CASE WHEN d.role = 'owner' OR ',' || m.role || ',' LIKE '%,owner,%' THEN 'owner'
            WHEN d.role = 'admin' OR ',' || m.role || ',' LIKE '%,admin,%' THEN 'admin'
            ELSE 'member' END
FROM member m
JOIN projects p ON p.workspace_id = m.organizationId
LEFT JOIN project_members d ON d.project_id = p.id AND d.user_id = m.userId
UNION ALL
SELECT d.project_id, d.user_id, d.role
FROM project_members d JOIN projects p ON p.id = d.project_id
WHERE NOT EXISTS (SELECT 1 FROM member m WHERE m.organizationId = p.workspace_id AND m.userId = d.user_id);

-- Leaving a workspace also ends the access people had as creators of projects in it. Projects they were invited to
-- directly stay open to them. A trigger, so every way of removing a member is covered.
CREATE TRIGGER member_leaves_workspace AFTER DELETE ON member BEGIN
  DELETE FROM project_members
  WHERE user_id = OLD.userId
    AND project_id IN (SELECT id FROM projects WHERE workspace_id = OLD.organizationId)
    AND NOT EXISTS (SELECT 1 FROM invitation i WHERE i.project_id = project_members.project_id AND i.accepted_by = OLD.userId);
END;
