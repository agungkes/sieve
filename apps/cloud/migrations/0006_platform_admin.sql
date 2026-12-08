-- Who actually joined through an invite link. The invitation email is only a label: any signed-in holder of the link may accept it once.
ALTER TABLE invitation ADD COLUMN accepted_by TEXT;
ALTER TABLE invitation ADD COLUMN accepted_at INTEGER;

-- Every super admin action, plus grants and revokes made with the CLI. Metadata only, never project content.
CREATE TABLE admin_audit (
  id INTEGER PRIMARY KEY,
  actor_id TEXT NOT NULL,
  actor_email TEXT NOT NULL,
  action TEXT NOT NULL,
  target_type TEXT NOT NULL,
  target_id TEXT NOT NULL,
  target_label TEXT NOT NULL,
  reason TEXT,
  created_at INTEGER NOT NULL
);
