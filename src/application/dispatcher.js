// The in-process event dispatcher (P5-D4, C2): one map from domain event type to effect. A use case calls
// dispatch once, after its write committed, with the events it pulled and the write result as context.
// It runs synchronously and is not awaited (fire-and-forget, as in Phase 4). Effects are best-effort live
// notifications: a missed `saved` is repaired by the client (R2), a missed disconnect by the access sweep.
// An effect that throws is caught and logged, so it never turns a committed write into an error answer
// (the deliberate behaviour change of P5-D4).
const crypto = require('node:crypto');

const sha256 = (text) => crypto.createHash('sha256').update(text).digest('hex');

function createDispatcher({ realtime, log }) {
  // P2-D3b payload, exactly as in Phase 2; the hash comes from the write result (h1), events stay ids-only.
  const saved = (event, { saved: row }, extra) =>
    realtime.broadcastToDoc(event.docId, 'saved', { docId: event.docId, version: row.version, hash: sha256(row.content), ...extra });

  const effects = {
    DocumentCreated: null,
    DocumentSaved: (event, context) => saved(event, context, {}),
    DocumentRestored: (event, context) => saved(event, context, { restored: true }), // P4-D7d 7d-6 (alpha)
    CollaboratorAdded: null, // a new member has no sockets on the document yet
    CollaboratorLevelChanged: (event) => realtime.disconnectFromDoc(event.docId, event.userId), // rejoin gets the new right
    CollaboratorRemoved: (event) => realtime.disconnectFromDoc(event.docId, event.userId),
    DocumentDeleted: (event) => realtime.disconnectFromDoc(event.docId) // everyone on it
  };

  return function dispatch(events, context = {}) {
    for (const event of events) {
      const effect = effects[event.type];
      if (!effect) continue;
      try {
        effect(event, context);
      } catch (err) {
        log.error('effect failed: ' + event.type + ' on document ' + event.docId, err, 'unhandled'); // counted (P5-D4 amendment)
      }
    }
  };
}

module.exports = { createDispatcher };
