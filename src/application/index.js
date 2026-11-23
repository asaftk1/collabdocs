// createApplication (P5-D5 W1, amendment A1): the application layer assembles itself. The composition root
// (server.js) and the test app (tests/fakes/test-app.js) call this one function, so the list of use cases
// exists once. It returns the use cases and the dispatcher only; the shared steps of documents.js stay
// internal. Ports are injected (no runtime import of src/infrastructure/).
//
// deps: documents, revisions, users (repositories), realtime (the RealtimeGateway, used by the dispatcher
// only), now () => Date, log (createLog from src/infrastructure/log.js).
const { createDispatcher } = require('./dispatcher');
const documents = require('./documents');
const sharing = require('./sharing');
const revisions = require('./revisions');

function createApplication(deps) {
  const dispatch = createDispatcher({ realtime: deps.realtime, log: deps.log });
  const d = { documents: deps.documents, revisions: deps.revisions, users: deps.users, now: deps.now, dispatch };
  return {
    listDocuments: documents.listDocuments(d),
    createDocument: documents.createDocument(d),
    getDocument: documents.getDocument(d),
    saveDocument: documents.saveDocument(d),
    deleteDocument: documents.deleteDocument(d),
    getMyAccess: sharing.getMyAccess(d),
    listAccess: sharing.listAccess(d),
    shareDocument: sharing.shareDocument(d),
    leaveDocument: sharing.leaveDocument(d),
    removeCollaborator: sharing.removeCollaborator(d),
    listRevisions: revisions.listRevisions(d),
    getRevision: revisions.getRevision(d),
    restoreRevision: revisions.restoreRevision(d),
    dispatch
  };
}

module.exports = { createApplication };
