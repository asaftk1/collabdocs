// Domain events (P4-D6). Frozen plain objects: type, docId, actorId, occurredAt (the `now` passed into the
// method) and the action's own small values. Ids only: no document text, no title, no email, no event id.
function event(type, docId, actorId, occurredAt, values) {
  return Object.freeze({ type, docId, actorId, occurredAt: new Date(occurredAt.getTime()), ...values });
}

module.exports = {
  documentCreated: (docId, actorId, at) => event('DocumentCreated', docId, actorId, at, {}),
  // revisionNumber: the checkpoint P4-D4 recorded with this save, or null.
  documentSaved: (docId, actorId, at, { version, revisionNumber }) => event('DocumentSaved', docId, actorId, at, { version, revisionNumber }),
  collaboratorAdded: (docId, actorId, at, { userId, level }) => event('CollaboratorAdded', docId, actorId, at, { userId, level }),
  collaboratorLevelChanged: (docId, actorId, at, { userId, from, to }) => event('CollaboratorLevelChanged', docId, actorId, at, { userId, from, to }),
  // removedBy: 'owner' (unshare) or 'self' (leave).
  collaboratorRemoved: (docId, actorId, at, { userId, removedBy }) => event('CollaboratorRemoved', docId, actorId, at, { userId, removedBy }),
  documentRestored: (docId, actorId, at, { restoredFrom, revisionNumbers, version }) =>
    event('DocumentRestored', docId, actorId, at, { restoredFrom, revisionNumbers: Object.freeze([...revisionNumbers]), version }),
  documentDeleted: (docId, actorId, at) => event('DocumentDeleted', docId, actorId, at, {})
};
