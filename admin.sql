-- Run this once against the existing ADNEXA PostgreSQL database.
-- Existing users and listings are not deleted or modified by this migration.
CREATE TABLE IF NOT EXISTS admin_activity_logs (
  id BIGSERIAL PRIMARY KEY,
  actor_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  action VARCHAR(100) NOT NULL,
  details JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_admin_activity_actor_created
  ON admin_activity_logs(actor_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_admin_activity_created
  ON admin_activity_logs(created_at DESC);
