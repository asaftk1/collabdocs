// Real-time handlers (P3-D2, 2A-R): the rules of the real-time channel, with no library import. The gateway
// (src/infrastructure/adapters/socketio.js) calls them and sends their answers unchanged (P2-D3, P2-D3b, P2-D3c, C9).
// The server only relays edits; it never applies them. Persistence stays the REST PUT (version/409).
const { storageCause } = require('../../infrastructure/errors');
const { readToken, sha256 } = require('../http/middleware/session');
const { uuidPattern } = require('../ids');
const { Document } = require('../../domain/document');
const { AccessLevel } = require('../../domain/access-level');
const { DomainError } = require('../../domain/errors');

const hashPattern = /^[0-9a-f]{64}$/;

// The Origin must be this site (blocks cross-site WebSocket hijacking). nginx passes the browser's
// Host header unchanged on the socket paths, so Origin host and Host must be equal.
function sameOrigin(origin, host) {
  try {
    return Boolean(origin) && new URL(origin).host === host;
  } catch (err) {
    return false;
  }
}

// sessions, documents: the repositories (src/infrastructure/ports/storage.js); log: src/infrastructure/log.js.
function createRealtimeHandlers({ sessions, documents, log }) {
  // Handshake, in the REST status order (P2-D2b): bad Origin, no or malformed cookie -> "unauthorized"
  // without the database; lookup fails -> "unavailable"; no valid session -> "unauthorized".
  async function authenticate(request) {
    const token = readToken(request);
    if (!token || !sameOrigin(request.headers.origin, request.headers.host)) {
      return { ok: false, code: 'unauthorized' };
    }
    const tokenHash = sha256(token);
    let session;
    try {
      session = await sessions.findLive(tokenHash);
    } catch (err) {
      log.error('storage error', storageCause(err), 'storage');
      return { ok: false, code: 'unavailable' };
    }
    if (!session) {
      return { ok: false, code: 'unauthorized' };
    }
    return { ok: true, userId: session.userId, tokenHash };
  }

  // join { docId } -> { ok: true, canEdit } | { error: "not_found" } | { error: "unavailable" }.
  // The session is checked again, then the domain decides (P4-D5 socket path): a non-member gets "not_found";
  // a member joins, and the edit right at join time (canEdit) is stored by the gateway, which acks exactly
  // { ok: true } (pinned by frozen tests; 4d point 1). Two repository calls: the session, then the document.
  // A stored row that breaks an invariant is logged (kind="invariant") and answered "not_found": the page
  // works without real-time, and its GET answers the 500 (P4-D7c 7c-4).
  async function onJoin(connection, msg) {
    const docId = msg && msg.docId;
    if (typeof docId !== 'string' || !uuidPattern.test(docId)) {
      return { error: 'not_found' };
    }
    try {
      const session = await sessions.findLive(connection.tokenHash);
      if (!session) {
        return { error: 'not_found' };
      }
      const state = await documents.load(docId);
      if (!state) {
        return { error: 'not_found' };
      }
      const doc = Document.load(state);
      if (!doc.canRead(session.userId)) {
        return { error: 'not_found' };
      }
      return { ok: true, canEdit: doc.canEdit(session.userId) };
    } catch (err) {
      if (err instanceof DomainError) {
        log.error('stored document breaks an invariant: ' + docId, err, 'invariant');
        return { error: 'not_found' };
      }
      log.error('storage error', storageCause(err), 'storage');
      return { error: 'unavailable' };
    }
  }

  // edit { docId, base, from, to, text }: relayed to the other members of the document, only from a
  // connection that joined it with the edit right (a Viewer's edits are dropped, P4-D3). Only the right stored
  // at join is checked: no storage access, so relaying keeps working during a database outage (P2-D3c).
  function onEdit(connection, msg) {
    if (!msg || typeof msg.docId !== 'string' || !connection.inDoc(msg.docId) || !connection.canEdit(msg.docId)) {
      return null;
    }
    const { base, from, to, text } = msg;
    const docId = msg.docId.toLowerCase(); // the canonical id of the rooms (4d review 1)
    if (typeof base !== 'string' || !hashPattern.test(base) || !Number.isInteger(from) || !Number.isInteger(to) ||
        from < 0 || to < from || typeof text !== 'string') {
      return null;
    }
    return { docId, base, from, to, text };
  }

  // Session sweep (B2): logout disconnects sockets through Redis, and the handshake checks the session only
  // once, so a socket can outlive its session (logout while Redis is down, expiry while connected). Every
  // SESSION_SWEEP_MS each replica checks the sessions of its own connections with ONE lookup and
  // disconnects the connections whose session is gone or expired. If the lookup fails, nobody is
  // disconnected (a database outage must not end live editing, P2-D3c).
  async function sweep(gateway) {
    const connections = gateway.localConnections();
    if (connections.length === 0) {
      return;
    }
    const hashes = [...new Set(connections.map((c) => c.tokenHash))];
    let live;
    try {
      live = await sessions.liveTokenHashes(hashes);
    } catch (err) {
      log.error('session sweep skipped', storageCause(err), 'storage');
      return;
    }
    const dead = connections.filter((c) => !live.has(c.tokenHash)).map((c) => c.id);
    if (dead.length > 0) {
      gateway.disconnectLocal(dead);
      log('info', { msg: 'session sweep', disconnected: dead.length });
    }
    await sweepAccess(gateway, connections.filter((c) => live.has(c.tokenHash)));
  }

  // Access re-check (P4-D7c 7c-6 option (b)): an access change normally disconnects the affected sockets on
  // every replica (disconnectFromDoc through the fan-out). With Redis down that reaches only the local
  // replica, so the sweep also asks for the current level of every (document, user) pair joined here, in ONE
  // lookup, and disconnects every connection whose level is gone or whose edit right changed. If the lookup
  // fails, nobody is disconnected (P2-D3c). This bounds a missed revoke to one sweep interval.
  async function sweepAccess(gateway, connections) {
    const pairs = new Map();
    for (const c of connections) {
      for (const d of c.docs) pairs.set(d.docId + ' ' + c.userId, { docId: d.docId, userId: c.userId });
    }
    if (pairs.size === 0) {
      return;
    }
    const asked = [...pairs.keys()];
    let rows;
    try {
      rows = await documents.levelsFor([...pairs.values()]);
    } catch (err) {
      log.error('access sweep skipped', storageCause(err), 'storage');
      return;
    }
    // Matched by position (rows come back in the order asked), never by the returned id's spelling.
    const level = new Map(asked.map((key, i) => [key, rows[i] ? rows[i].level : undefined]));
    const stale = connections
      .filter((c) => c.docs.some((d) => {
        const current = level.get(d.docId + ' ' + c.userId);
        return current === null || current === undefined || AccessLevel.allows(current, 'edit') !== d.canEdit;
      }))
      .map((c) => c.id);
    if (stale.length > 0) {
      gateway.disconnectLocal(stale);
      log('info', { msg: 'access sweep', disconnected: stale.length });
    }
  }

  return { authenticate, onJoin, onEdit, sweep };
}

module.exports = { createRealtimeHandlers };
