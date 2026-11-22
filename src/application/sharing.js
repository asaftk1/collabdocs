// Sharing use cases U6-U10 (P5-D1). The rights table lives only in the domain: these functions name no level
// and no owner field (layers.test.js check (4)). U8-U10 write through documents.changeAccess, which holds
// its transaction around `decide` and calls it exactly once, synchronously (P4-D5 5a); the aggregate built
// inside `decide` is kept outside it, and its events are pulled only after changeAccess resolved (after the
// COMMIT). A throw in `decide` rolls back and passes through; null means `decide` never ran (P5-D4).
//
// Dependencies (injected): documents (repository), users (repository), now () => Date, dispatch.
const { Document } = require('../domain/document');
const { notFound } = require('./errors');
const { toMyAccess, toAccessEntry } = require('./mappers');
const { loadDocument } = require('./documents');

/** U6 GetMyAccess. Input { userId, docId }. Output { level }. */
const getMyAccess = ({ documents }) => async ({ userId, docId }) => {
  const doc = await loadDocument(documents, docId);
  doc.assertCan(userId, 'read');
  return toMyAccess(doc.levelOf(userId));
};

/** U7 ListAccess. Input { userId, docId }. Output [{ userId, email, level, grantedAt }]. */
const listAccess = ({ documents }) => async ({ userId, docId }) => {
  const doc = await loadDocument(documents, docId);
  doc.assertCan(userId, 'viewAccess');
  return (await documents.listAccess(doc.id)).map(toAccessEntry);
};

/** U8 ShareDocument. Input { userId, docId, email (trimmed by the web layer), level }. Output { userId, email, level, grantedAt }. */
const shareDocument = ({ documents, users, now, dispatch }) => async ({ userId, docId, email, level }) => {
  // Looked up first; the domain answers 404 / 403 before it uses the result (no_account), so only a member
  // with the share right learns whether the email has an account (P4-D7c 7c-2).
  const target = await users.findByEmail(email);
  const at = now();
  let doc = null;
  let entry = null;
  const result = await documents.changeAccess(docId, (state) => {
    doc = Document.load(state);
    const grant = doc.share(userId, target ? target.id : null, level, at);
    entry = grant || doc.collaborators.find((c) => c.userId === target.id); // same level again: no change
    return grant ? { grant } : null;
  });
  if (!result) {
    throw notFound();
  }
  dispatch(doc.pullEvents(), {});
  return toAccessEntry({ ...entry, email: target.email });
};

/** U9 LeaveDocument. Input { userId, docId }. Output nothing. */
const leaveDocument = ({ documents, now, dispatch }) => async ({ userId, docId }) => {
  const at = now();
  let doc = null;
  const result = await documents.changeAccess(docId, (state) => {
    doc = Document.load(state);
    return doc.leave(userId, at) ? { revoke: userId } : null;
  });
  if (!result) {
    throw notFound();
  }
  dispatch(doc.pullEvents(), {});
};

/** U10 RemoveCollaborator. Input { userId, docId, targetUserId }. Output nothing. */
const removeCollaborator = ({ documents, now, dispatch }) => async ({ userId, docId, targetUserId }) => {
  const at = now();
  const target = targetUserId.toLowerCase(); // ids are stored in lower case (uuid columns)
  let doc = null;
  const result = await documents.changeAccess(docId, (state) => {
    doc = Document.load(state);
    return doc.unshare(userId, target, at) ? { revoke: target } : null; // not a member: no change, no event
  });
  if (!result) {
    throw notFound();
  }
  dispatch(doc.pullEvents(), {});
};

module.exports = { getMyAccess, listAccess, shareDocument, leaveDocument, removeCollaborator };
