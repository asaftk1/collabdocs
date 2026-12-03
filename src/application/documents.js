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
const { collabSteps } = require('./collab');

async function loadState(documents, docId) {
  const state = await documents.load(docId);
  if (!state) {
    throw notFound();
  }
  return state;
}

async function loadDocument(documents, docId) {
  return Document.load(await loadState(documents, docId));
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

/**
 * U4 SaveDocument. Input { userId, docId, content, version }. Output the document DTO; conflict carries { currentVersion, shared }.
 * 2f-4 (P2-F1 D2): a flush then a replace transaction in ONE write. The domain is asked first on the stored state (rights, stale
 * version, limits: the same answers as before); then the live text is flushed in, the revision is taken from it, the text is
 * replaced in the engine and written together with the merged ydoc, and every editor receives the replace.
 */
const saveDocument = (d) => ({ userId, docId, content, version }) => collabSteps(d).exclusive(docId, async () => {
  const { documents, now, dispatch } = d;
  const steps = collabSteps(d);
  const state = await loadState(documents, docId);
  const at = now();
  try {
    Document.load(state).save(userId, content, version, at);
  } catch (err) {
    throw staleToConflict(err, Document.load(state), true);
  }
  const flushed = await steps.flush(state.id);
  if (!flushed) {
    throw notFound();
  }
  const doc = Document.load(flushed.content === state.content ? state : { ...state, content: flushed.content });
  const rows = doc.save(userId, content, version, at);
  const saved = await steps.replaceAndSave({ docId: doc.id, content, savedBy: userId, version, at, rows: plainRows(rows) });
  if (!saved) {
    return afterLostWrite(documents, doc.id, userId, 'edit', true);
  }
  dispatch(doc.pullEvents(), { saved });
  steps.releaseIfUnwatched(doc.id);
  return toDocument(saved);
});

/** U5 DeleteDocument. Input { userId, docId }. Output nothing. */
const deleteDocument = (d) => async ({ userId, docId }) => {
  const { documents, now, dispatch } = d;
  const doc = await loadDocument(documents, docId);
  doc.delete(userId, now());
  // Two deletes racing past the load: the loser finds nothing and gets 404, as in Phase 3 (finding 5).
  if (!(await documents.delete(doc.id))) {
    throw notFound();
  }
  dispatch(doc.pullEvents(), {});
  collabSteps(d).drop(doc.id); // the open document of this replica goes with the row; DocumentDeleted disconnects every replica's sockets
};

module.exports = {
  listDocuments, createDocument, getDocument, saveDocument, deleteDocument,
  // shared private steps (sharing.js, revisions.js)
  loadState, loadDocument, afterLostWrite, staleToConflict, plainRows
};
