// Real-time use cases U14-U15 (P5-D1, (b2); P5-D1 amendments). The socket handshake, the edit relay and the
// session part of the sweep make no domain decision and stay in src/web/realtime/handlers.js (P5-D5
// amendment D1a). The join handler maps what U14 throws to the ack (P5-D3 socket mapping).
//
// Dependencies (injected): sessions and documents (repositories), realtime (the RealtimeGateway: U15 uses
// disconnectLocal on this replica's connections).
const { Document } = require('../domain/document');
const { AccessLevel } = require('../domain/access-level');
const { notFound } = require('./errors');

/**
 * U14 JoinDocument. Input { tokenHash, docId }. Output { canEdit } (internal: the gateway stores it; the
 * ack stays exactly { ok: true }). Throws not_found (no live session, no document), the domain's not_member
 * or invalid_stored_state; storage errors pass through. Two repository calls: the session, then the document.
 */
const joinDocument = ({ sessions, documents }) => async ({ tokenHash, docId }) => {
  const session = await sessions.findLive(tokenHash);
  if (!session) {
    throw notFound();
  }
  const state = await documents.load(docId);
  if (!state) {
    throw notFound();
  }
  const doc = Document.load(state);
  doc.assertCan(session.userId, 'read');
  return { canEdit: doc.can(session.userId, 'edit') };
};

/**
 * U15 CheckLiveAccess (P4-D7c 7c-6 (b)). Input { connections }: this replica's connections whose session is
 * live (the session sweep ran first). ONE level lookup for every (document, user) pair joined here; every
 * connection whose level is gone or whose edit right changed is disconnected. Output { disconnected }
 * (P5-D1 amendment D2a: the timer writes the log lines). A failed lookup throws and disconnects nobody
 * (P2-D3c).
 */
const checkLiveAccess = ({ documents, realtime }) => async ({ connections }) => {
  const pairs = new Map();
  for (const c of connections) {
    for (const d of c.docs) pairs.set(d.docId + ' ' + c.userId, { docId: d.docId, userId: c.userId });
  }
  if (pairs.size === 0) {
    return { disconnected: 0 };
  }
  const asked = [...pairs.keys()];
  const rows = await documents.levelsFor([...pairs.values()]);
  // Matched by position (rows come back in the order asked), never by the returned id's spelling.
  const level = new Map(asked.map((key, i) => [key, rows[i] ? rows[i].level : undefined]));
  const stale = connections
    .filter((c) => c.docs.some((d) => {
      const current = level.get(d.docId + ' ' + c.userId);
      return current === null || current === undefined || AccessLevel.allows(current, 'edit') !== d.canEdit;
    }))
    .map((c) => c.id);
  if (stale.length > 0) {
    realtime.disconnectLocal(stale);
  }
  return { disconnected: stale.length };
};

module.exports = { joinDocument, checkLiveAccess };
