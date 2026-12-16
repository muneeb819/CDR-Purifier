-- Audit events are append-only: ordinary roles cannot change or remove them.
CREATE OR REPLACE FUNCTION audit_events_immutable() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'audit_events is append-only';
END;
$$ LANGUAGE plpgsql;
--> statement-breakpoint
CREATE TRIGGER audit_events_no_update BEFORE UPDATE OR DELETE ON audit_events
  FOR EACH ROW EXECUTE FUNCTION audit_events_immutable();
--> statement-breakpoint
CREATE TRIGGER audit_events_no_truncate BEFORE TRUNCATE ON audit_events
  FOR EACH STATEMENT EXECUTE FUNCTION audit_events_immutable();
--> statement-breakpoint
-- First organization; existing admins become its organization administrators.
INSERT INTO organizations (name, status, entitlements)
SELECT 'MMA Digital Labs', 'active', '{"plan":"internal"}'::jsonb
WHERE NOT EXISTS (SELECT 1 FROM organizations);
--> statement-breakpoint
INSERT INTO organization_memberships (org_id, user_id, role)
SELECT o.id, u.id, CASE WHEN u.role = 'admin' THEN 'org_admin' WHEN u.role = 'operator' THEN 'ops_manager' ELSE 'read_only' END
FROM users u CROSS JOIN (SELECT id FROM organizations ORDER BY created_at LIMIT 1) o
ON CONFLICT DO NOTHING;
