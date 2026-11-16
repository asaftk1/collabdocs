-- Phase 2e-3: WorkOS is the only login (P2-E13, W2).
-- Runs after the data wipe (scripts/wipe-data.sh). On a database that still has users without a WorkOS id
-- it stops with a clear message instead of changing anything (the migration runs in one transaction).

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM users WHERE workos_user_id IS NULL) THEN
    RAISE EXCEPTION 'users without a WorkOS id exist: back up and wipe the data first (scripts/wipe-data.sh, P2-E13)';
  END IF;
END
$$;

-- No password material is stored any more (AC1 check 3).
ALTER TABLE users DROP COLUMN password_hash;

-- Every user row belongs to a WorkOS user.
ALTER TABLE users ALTER COLUMN workos_user_id SET NOT NULL;
