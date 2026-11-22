// Revision use cases U11-U13 (P5-D1, P4-D4). The right is asked before revision n is fetched (4a reviewer
// finding 7): a member without the right gets 403 and a non-member 404, whether or not revision n exists.
//
// Dependencies (injected): documents (repository), revisions (repository), now () => Date, dispatch.
const { Revision } = require('../domain/revision');
const { revisionNotFound } = require('./errors');
const { toDocument, toRevisionSummary, toRevisionDetail } = require('./mappers');
const { loadDocument, afterLostWrite, staleToConflict, plainRows } = require('./documents');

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

/** U13 RestoreRevision. Input { userId, docId, number, version }. Output the document DTO; conflict without `shared` (not counted, M1). */
const restoreRevision = ({ documents, revisions, now, dispatch }) => async ({ userId, docId, number, version }) => {
  const doc = await loadDocument(documents, docId);
  doc.assertCan(userId, 'restore');
  const row = await revisions.get(doc.id, number);
  if (!row) {
    throw revisionNotFound();
  }
  const at = now();
  let rows;
  try {
    rows = doc.restore(userId, new Revision(row), version, at);
  } catch (err) {
    throw staleToConflict(err, doc, false);
  }
  const saved = await documents.saveContent({ id: doc.id, expectedVersion: version, content: doc.content, savedBy: userId, now: at, revisions: plainRows(rows) });
  if (!saved) {
    return afterLostWrite(documents, doc.id, userId, 'restore', false);
  }
  dispatch(doc.pullEvents(), { saved });
  return toDocument(saved);
};

module.exports = { listRevisions, getRevision, restoreRevision };
