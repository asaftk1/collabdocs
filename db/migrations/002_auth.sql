-- Phase 2a: identity and ownership (P2-D2, P2-S1).

CREATE TABLE users (
  id             uuid PRIMARY KEY,
  email          text NOT NULL UNIQUE CHECK (email = lower(email)),
  password_hash  text NOT NULL,
  created_at     timestamptz NOT NULL DEFAULT now()
);

-- Opaque server sessions: only the SHA-256 hash of the cookie token is stored.
CREATE TABLE sessions (
  token_hash  text PRIMARY KEY,
  user_id     uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  created_at  timestamptz NOT NULL DEFAULT now(),
  expires_at  timestamptz NOT NULL
);

CREATE INDEX sessions_user_id_idx ON sessions (user_id);

-- P2-S1: documents created before Phase 2 have no owner and are deleted (there is no real data).
DELETE FROM documents;

ALTER TABLE documents ADD COLUMN owner_id uuid NOT NULL REFERENCES users (id);

-- The per-user list: WHERE owner_id = $1 ORDER BY updated_at DESC.
CREATE INDEX documents_owner_updated_idx ON documents (owner_id, updated_at DESC);
