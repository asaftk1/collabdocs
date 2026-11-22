// Document use cases U1-U5 (P5-D1) and the private steps the other use case files share (load, lost write).
// Each use case is its own factory with only the dependencies it needs; it returns a function that takes a
// plain input and returns mapper output or nothing, never a domain object (AC2). Input-format checks stay in
// the web layer. Steps run in the order that gives the status order: load (404) -> assertCan (403) ->
// domain rule (400) -> version (409) -> version limit (503). Events are pulled and dispatched only after the
// awaited write resolved, so a failed write never has an effect (P5-D4, no phantom events).
//
// Dependencies (injected; JSDoc only, no runtime import of src/infrastructure/):
//   documents  the document repository (src/infrastructure/ports/storage.js)
//   now        () => Date
//   dispatch   (events, context) => void, from dispatcher.js
const crypto = require('node:crypto');
const { Document } = require('../domain/document');
const { notFound, conflict } = require('./errors');
const { toDocument, toListItem } = require('./mappers');

async function loadDocument(documents, docId) {
  const state = await documents.load(docId);
  if (!state) {
    throw notFound();
  }
  return Document.load(state);
}

// A write that found another version (or no document) after the domain accepted it: the domain is asked
// again on the fresh state, so a member removed meanwhile gets 404 (C3) and a lowered one 403; otherwise a
// conflict with the stored version (P2-D3b; 4c reviewer finding 2). `shared` only for U4 (M1).
async function afterLostWrite(documents, docId, userId, action, withShared) {
  const state = await documents.load(docId);
  if (!state) {
    throw notFound();
  }
  Document.load(state).assertCan(userId, action);
  throw conflict(withShared ? { currentVersion: state.version, shared: state.collaborators.length > 0 } : { currentVersion: state.version });
}

// The domain's stale_version becomes the application conflict, so U4 and U13 throw one code on both stale
// paths (P5-D3).
function staleToConflict(err, doc, withShared) {
  if (err && err.code === 'stale_version') {
    const { currentVersion } = err.details;
    return conflict(withShared ? { currentVersion, shared: doc.collaborators.length > 0 } : { currentVersion });
  }
  return err;
}

const plainRows = (rows) => rows.map((r) => ({ ...r }));

/** U1 ListDocuments. Input { userId }. Output [{ id, title, updatedAt }]. */
const listDocuments = ({ documents }) => async ({ userId }) =>
  (await documents.listForUser(userId)).map(toListItem);

/** U2 CreateDocument. Input { userId, title }. Output the document DTO. */
const createDocument = ({ documents, now, dispatch }) => async ({ userId, title }) => {
  const doc = Document.create({ id: crypto.randomUUID(), title, creatorId: userId, now: now() });
  const created = await documents.create({ ...doc.toRecord(), now: doc.createdAt });
  dispatch(doc.pullEvents(), {});
  return toDocument(created);
};

/** U3 GetDocument. Input { userId, docId }. Output the document DTO. */
const getDocument = ({ documents }) => async ({ userId, docId }) => {
  const doc = await loadDocument(documents, docId);
  doc.assertCan(userId, 'read');
  return toDocument(doc);
};

/** U4 SaveDocument. Input { userId, docId, content, version }. Output the document DTO; conflict carries { currentVersion, shared }. */
const saveDocument = ({ documents, now, dispatch }) => async ({ userId, docId, content, version }) => {
  const doc = await loadDocument(documents, docId);
  const at = now();
  let rows;
  try {
    rows = doc.save(userId, content, version, at);
  } catch (err) {
    throw staleToConflict(err, doc, true);
  }
  const saved = await documents.saveContent({ id: doc.id, expectedVersion: version, content, savedBy: userId, now: at, revisions: plainRows(rows) });
  if (!saved) {
    return afterLostWrite(documents, doc.id, userId, 'edit', true);
  }
  dispatch(doc.pullEvents(), { saved });
  return toDocument(saved);
};

/** U5 DeleteDocument. Input { userId, docId }. Output nothing. */
const deleteDocument = ({ documents, now, dispatch }) => async ({ userId, docId }) => {
  const doc = await loadDocument(documents, docId);
  doc.delete(userId, now());
  // Two deletes racing past the load: the loser finds nothing and gets 404, as in Phase 3 (finding 5).
  if (!(await documents.delete(doc.id))) {
    throw notFound();
  }
  dispatch(doc.pullEvents(), {});
};

module.exports = {
  listDocuments, createDocument, getDocument, saveDocument, deleteDocument,
  // shared private steps (sharing.js, revisions.js)
  loadDocument, afterLostWrite, staleToConflict, plainRows
};
