-- Keys belong to a user and a project (organization id). Legacy keys keep user_id NULL until revoked.
ALTER TABLE api_keys ADD COLUMN user_id TEXT;
ALTER TABLE api_keys ADD COLUMN last_used_at INTEGER;
CREATE INDEX api_keys_project ON api_keys (project_id);

-- Who wrote what, taken from the API key on the server. NULL for legacy keys and older rows.
ALTER TABLE events ADD COLUMN author_id TEXT;
ALTER TABLE memories ADD COLUMN updated_by TEXT;
ALTER TABLE shared_sources ADD COLUMN created_by TEXT;

-- Every legacy project id becomes an organization with id = slug = the old id, so no data row is rewritten.
-- It has no members until someone runs `bun run keys claim <slug> <email>`.
INSERT INTO organization (id, name, slug, createdAt)
SELECT project_id, project_id, project_id, strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
FROM (
  SELECT project_id FROM api_keys
  UNION SELECT project_id FROM events
  UNION SELECT project_id FROM memories
  UNION SELECT project_id FROM shared_sources
)
WHERE project_id NOT IN (SELECT id FROM organization) AND project_id NOT IN (SELECT slug FROM organization);
