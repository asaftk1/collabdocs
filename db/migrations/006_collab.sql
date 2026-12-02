-- Phase 2f (P2-F1, P2-F3): the merged Yjs state and its generation. Additive: old code ignores both columns.
-- ydoc is NULL until a document is first opened for concurrent editing (the engine seeds it from `content`);
-- `content` stays the projection every other reader uses. generation changes only when the Yjs lineage is
-- rebuilt (compaction, or the open-time rebuild), so a client holding an older generation must resync.
ALTER TABLE documents
  ADD COLUMN ydoc       bytea,
  ADD COLUMN generation integer NOT NULL DEFAULT 0;
