-- Phase 4b: sharing, revision history and the title rule (P4-D7b 7b-3, P4-D3, P4-D4, P4-D5).
-- Runs in one transaction (scripts/init-schema.js). If a stored title breaks the title rule it stops with a
-- clear message and changes nothing.

-- The title rule, identical to the domain (src/domain/title.js, P4-D7b): stored trimmed, 1 to 200 code points.
-- The trim set is the characters JavaScript's trim() removes, written out (btrim's default is spaces only):
-- tab, LF, VT, FF, CR, space, U+00A0, U+1680, U+2000-U+200A, U+2028, U+2029, U+202F, U+205F, U+3000, U+FEFF.
-- char_length counts code points in a UTF-8 database (an emoji is 1, as in the domain).
CREATE FUNCTION title_is_valid(t text) RETURNS boolean LANGUAGE sql IMMUTABLE STRICT AS $$
  SELECT t = btrim(t, U&'\0009\000A\000B\000C\000D\0020\00A0\1680\2000\2001\2002\2003\2004\2005\2006\2007\2008\2009\200A\2028\2029\202F\205F\3000\FEFF')
     AND char_length(t) BETWEEN 1 AND 200
$$;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM documents WHERE NOT title_is_valid(title)) THEN
    RAISE EXCEPTION 'documents with a title that breaks the title rule exist (stored trimmed, 1 to 200 characters): fix those titles first; nothing was changed (P4-D7b)';
  END IF;
END
$$;

ALTER TABLE documents ADD CONSTRAINT documents_title_rule CHECK (title_is_valid(title));

-- Grants (P4-D3): only Editor and Viewer are ever granted; one grant per (document, user).
-- Deleting a document or a user removes its grants (P4-D7b user deletion (i)).
CREATE TABLE document_access (
  document_id  uuid NOT NULL REFERENCES documents (id) ON DELETE CASCADE,
  user_id      uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  level        text NOT NULL CHECK (level IN ('editor', 'viewer')),
  granted_at   timestamptz NOT NULL,
  PRIMARY KEY (document_id, user_id)
);

-- "Documents shared with me" (the list, P4-D7b 7b-2).
CREATE INDEX document_access_user_idx ON document_access (user_id);

-- Revisions (P4-D4, P4-D5 5a): append-only, numbered per document. A deleted document takes its history with
-- it (P4-D4 4d); a deleted user leaves their revisions without an author.
CREATE TABLE revisions (
  document_id    uuid NOT NULL REFERENCES documents (id) ON DELETE CASCADE,
  number         integer NOT NULL CHECK (number >= 1),
  content        text NOT NULL,
  saved_by       uuid REFERENCES users (id) ON DELETE SET NULL,
  kind           text NOT NULL CHECK (kind IN ('baseline', 'checkpoint', 'before_restore', 'restore')),
  restored_from  integer,
  doc_version    integer NOT NULL CHECK (doc_version >= 1),
  created_at     timestamptz NOT NULL,
  PRIMARY KEY (document_id, number),
  CHECK ((kind = 'restore') = (restored_from IS NOT NULL)),
  CHECK (restored_from >= 1 AND restored_from < number)
);

-- The revision summary on the document row (P4-D5): read with the document, so a save needs no extra query.
ALTER TABLE documents
  ADD COLUMN last_saved_by uuid REFERENCES users (id) ON DELETE SET NULL,
  ADD COLUMN last_revision_number integer,
  ADD COLUMN last_revision_at timestamptz,
  ADD COLUMN last_revision_version integer;

-- Backfill (P4-D4): a document past version 1 gets revision 1 (baseline) with its current text, saved by its
-- owner (before Phase 4 only the owner could save). Version-1 documents are empty and get none.
INSERT INTO revisions (document_id, number, content, saved_by, kind, restored_from, doc_version, created_at)
  SELECT id, 1, content, owner_id, 'baseline', NULL, version, updated_at FROM documents WHERE version > 1;

UPDATE documents SET last_saved_by = owner_id;
UPDATE documents SET last_revision_number = 1, last_revision_at = updated_at, last_revision_version = version
  WHERE version > 1;
