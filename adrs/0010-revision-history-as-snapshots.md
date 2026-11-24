# ADR 0010: Revision history as full-text snapshots of the replaced text, on a time or change-of-saver trigger

- **Status:** accepted (Phase 4). In place today.
- **Date of the decision:** Phase 4 (P4-D4 4a-4d and retention, P4-D5 5a, 2026-11-19). This record was written in Phase 6 (2026-11-24) from the decision log.
- **Source in the log (`architecture-decisions.md`):** P4-D4 (4a what is recorded, 4b restore, 4c R6b, 4d delete, retention R1), P4-D5 5a (Revision as its own append-only aggregate), P4-D7b 7b-3 and 7b-4 (the `revisions` table, the one-statement save). P4-D4 4e (no merge) is in ADR 0006. All fields were confirmed by the architect when they were made; nothing here is DRAFT.

## Context
- **Real context, as recorded:** a course requirement first. The Phase 4 worksheet asked for version history: earlier revisions can be listed, retrieved and restored, rollback never destroys history, and "every meaningful edit" is recoverable (P4-FR3, P4-AC5). The trigger and storage design were chosen for technical reasons.
- **The save cadence is fixed by ADR 0006:** a debounced PUT about every second while someone types. At P1 sizing that is 200 saves/s on average at MVP (2,000 at 10x), on documents of about 20 KB. A revision per save would be about 346 GB/day at MVP.
- **The real risk is a bad edit by another person:** with sharing (ADR 0009), someone else's save is the main way good text gets overwritten. The architect's example: revision 1 at 10:00, A writes good text G until 10:09, B saves a bad edit. A design that records the *new* text at a checkpoint never stores G.
- **Plain text, last-saved-wins per version, no merge** (ADRs 0001, 0006): a revision is simply "the whole text at a version".

## Decision
- **What is recorded (4a, option 2b):** a save records a revision holding the **text it replaces** (the stored text before this save), when either
  - **time:** the last revision (or the document's creation) is at least **10 minutes** old; or
  - **change of saver:** the saver differs from whoever saved the replaced text, and the last revision is at least **1 minute** old.

  The constants are in the domain (`CHECKPOINT_INTERVAL_MS`, `SAVER_CHANGE_FLOOR_MS` in `src/domain/document.js`), not in configuration. Version 1 (always empty) is never recorded, nor a version the last revision already holds.
- **Each revision is a full-text snapshot:** number (1, 2, 3 per document), the text, `savedBy`, kind (`baseline`, `checkpoint`, `before_restore`, `restore`), `restoredFrom`, the `version` it holds, and its time. Existing documents got revision 1 (`baseline`) from migration 005.
- **Revision is its own append-only aggregate (P4-D5 5a),** keyed by (document, number), created only through `Document.save` and `Document.restore`, never changed. It is written in the same SQL statement as the document update (`saveContent`, a CTE; ADR 0003), so a 409 records nothing.
- **Restore (4b):** Owner and Editor; it carries the client's `version` and is refused with 409 when stale, like a save. It records the current text first (`before_restore`) unless the last revision already holds it, then a `restore` revision, then sets the text and bumps `version`. At most two rows; nothing is erased; a restore is undone by restoring its `before_restore`. Other tabs learn of it through `saved { ..., restored: true }` and R6b (ADR 0006).
- **Delete (4d):** a hard delete removes the document's revisions with it (cascade). No trash bin.
- **Retention (R1):** no pruning; a numeric trigger instead (below).
- **Reads:** `GET /api/docs/:id/revisions` lists revisions without content (`byMe` only, no names); `GET .../revisions/:n` returns one with its text (ADR 0009).

## Alternatives Considered
All confirmed by the architect when the decisions were made.
- **Record the new text every 10 minutes** (option 0). Captures the start of an editing burst and loses the good text G in the example. Rejected.
- **The replaced text every 10 minutes only** (option 1). The cheapest (about 0.58 GB/day at MVP), but still loses up to 10 minutes of another person's work.
- **The replaced text on every change of saver, no floor** (option 2). Two co-editors save alternately, so a shared document can record on almost every save (about 35 GB/day at MVP if 10% of saves are shared).
- **Both the replaced and the new text** (option 3). Twice the rows of option 1; half of them add nothing, and the within-window gap stays.
- **Every save, every minute, or manual only.** About 346 GB/day at MVP; ten times option 1; or fails "every meaningful edit".
- **Revision inside the Document aggregate, or plain records** (P4-D5 5a ii, iii). Blurs what "inside" means; or no domain rule guards their creation.
- **The server uses the version it loaded for a restore** (4b). A simpler client, but the restorer may overwrite text they never saw.
- **Soft delete or a trash bin** (4d). Undo, but a new feature and a filter on every query.
- **Thinning (for example everything for 30 days, then one per day) or a cap per document** (retention R2, R3). Both break P4-FR3 ("earlier revisions can be retrieved"), and a cap loses the oldest history of the most edited documents first.

Event sourcing was not among the options in Phase 4; it is evaluated in `phase6-analysis.md` (Analysis 3).

## Consequences
All confirmed by the architect when the decisions were made.
- **States between triggers are lost:** up to 10 minutes of one's own work, up to 1 minute of work replaced by someone else.
- **The newest text is not a revision:** the current text is the document itself; it becomes a revision only when a later save, a restore or a change of saver replaces it.
- **Storage now tracks writes, not documents:** history adds up to about 0.4 TB/year at MVP and 4 TB/year at 10x (upper bound, full 20 KB snapshots, no pruning). Every one of the 31 kept dumps (24 hourly + 7 daily) holds all history, so dump size and duration grow with it.
- **Accidental delete is recoverable only from backups,** and erasure is not immediate: copies stay in the dumps for up to 7 days and in any off-host copies.
- **"What did it look like at 3 pm last Tuesday?"** is answered only to the nearest recorded revision (at most 10 minutes, or 1 minute after a change of saver), not to the keystroke. *(Added in Phase 6: a restatement of the first consequence, for Analysis 3; not in the log.)*
- **A save is two aggregates in one transaction:** a deliberate exception (ADR 0009).

**Revisit when** (confirmed when the decisions were made):
- the revisions table passes 100 GB, the hourly dump no longer finishes well within its hour, or the backup volume passes 70% of its disk: first try compression or delta storage; prune only with a change to P4-FR3 (product and legal);
- users report lost work between triggers (shrink the intervals);
- users ask to undo a delete (a trash bin);
- a compliance need for immediate erasure appears (the backup rotation must handle it);
- the 409 rate on shared documents makes CRDT necessary (ADR 0006), which would change what a revision stores. *(Added in Phase 6, linking P4-D4 4e; not in the log as a revision trigger.)*
