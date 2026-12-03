// Revision use cases U11-U13 (P5-D1, P4-D4). The right is asked before revision n is fetched (4a reviewer
// finding 7): a member without the right gets 403 and a non-member 404, whether or not revision n exists.
//
// Dependencies (injected): documents (repository), revisions (repository), now () => Date, dispatch.
const { Revision } = require('../domain/revision');
const { revisionNotFound } = require('./errors');
const { toDocument, toRevisionSummary, toRevisionDetail } = require('./mappers');
const { Document } = require('../domain/document');
const { loadState, loadDocument, afterLostWrite, staleToConflict, plainRows } = require('./documents');
const { collabSteps } = require('./collab');

/** U11 ListRevisions. Input { userId, docId }. Output [{ number, kind, restoredFrom, docVersion, createdAt, byMe }]. */
const listRevisions = ({ documents, revisions }) => async ({ userId, docId }) => {
  const doc = await loadDocument(documents, docId);
  doc.assertCan(userId, 'history');
  return (await revisions.list(doc.id)).map((r) => toRevisionSummary(r, userId));
};

/** U12 GetRevision. Input { userId, docId, number }. Output the summary plus content. */
const getRevision = ({ documents, revisions }) => async ({ userId, docId, number }) => {
  const doc = await loadDocument(documents, docId);
  doc.assertCan(userId, 'history');
  const r = await revisions.get(doc.id, number);
  if (!r) {
    throw revisionNotFound();
  }
  return toRevisionDetail(r, userId);
};

/**
 * U13 RestoreRevision. Input { userId, docId, number, version }. Output the document DTO; conflict without `shared` (not counted, M1).
 * 2f-4 (P2-F1 D2, AC-F8): the restore is a transaction on the live document after a flush; `before_restore` holds the live text.
 */
const restoreRevision = (d) => ({ userId, docId, number, version }) => collabSteps(d).exclusive(docId, async () => {
  const { documents, revisions, now, dispatch } = d;
  const steps = collabSteps(d);
  const state = await loadState(documents, docId);
  Document.load(state).assertCan(userId, 'restore');
  const row = await revisions.get(state.id, number);
  if (!row) {
    throw revisionNotFound();
  }
  const at = now();
  try {
    Document.load(state).restore(userId, new Revision(row), version, at);
  } catch (err) {
    throw staleToConflict(err, Document.load(state), false);
  }
  const flushed = await steps.flush(state.id);
  if (!flushed) {
    throw revisionNotFound();
  }
  const doc = Document.load(flushed.content === state.content ? state : { ...state, content: flushed.content });
  const rows = doc.restore(userId, new Revision(row), version, at);
  const saved = await steps.replaceAndSave({ docId: doc.id, content: doc.content, savedBy: userId, version, at, rows: plainRows(rows) });
  if (!saved) {
    return afterLostWrite(documents, doc.id, userId, 'restore', false);
  }
  dispatch(doc.pullEvents(), { saved });
  steps.releaseIfUnwatched(doc.id);
  return toDocument(saved);
});

module.exports = { listRevisions, getRevision, restoreRevision };
