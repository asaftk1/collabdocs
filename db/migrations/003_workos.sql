-- Phase 2e-2: WorkOS identity (P2-E1, P2-E9, P2-S10 L3).

-- The WorkOS user a row belongs to. Null for a legacy user until the import (2e-3) or their first
-- WorkOS login stores it.
ALTER TABLE users ADD COLUMN workos_user_id text UNIQUE;

-- Users created through WorkOS have no password here (passwords live at WorkOS).
ALTER TABLE users ALTER COLUMN password_hash DROP NOT NULL;

-- The WorkOS session behind one of our sessions, needed for the WorkOS logout URL (P2-E8, C14).
ALTER TABLE sessions ADD COLUMN workos_session_id text;
