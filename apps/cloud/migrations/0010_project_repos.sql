-- Which local repo a project was linked from (`<repo>-<first commit>`, the local index id). Not unique: two people
-- with the same repo each get their own project, and teammates find the shared one through their memberships.
CREATE TABLE project_repos (
  project_id TEXT PRIMARY KEY,
  repo_id TEXT NOT NULL
);
CREATE INDEX project_repos_repo ON project_repos (repo_id);
