CREATE TABLE documents (
  id          uuid PRIMARY KEY,
  title       text NOT NULL,
  content     text NOT NULL DEFAULT '',
  version     integer NOT NULL DEFAULT 1,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX documents_updated_at_idx ON documents (updated_at DESC);
