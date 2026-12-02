// Real-time handlers (P3-D2, 2A-R): the rules of the real-time channel, with no library import. The gateway
// (src/infrastructure/adapters/socketio.js) calls them and sends their answers unchanged (P2-D3, P2-D3b, P2-D3c, C9).
// Since 2f-4 (P2-F1) the server also holds the merged Yjs document of each open document: `sync` and `update` go to the
// use cases U16-U17, the persist loop (collab-loop.js) calls U18, and PUT stays the REST write (version/409). The old `edit`
// relay (onEdit) stays as an alias until the 2f-5 client sends `update`.
const { storageCause } = require('../../infrastructure/errors');
const { readToken, sha256 } = require('../http/middleware/session');
const { uuidPattern } = require('../ids');
const { DomainError } = require('../../domain/errors');
const { createCollabLoop } = require('./collab-loop');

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

// sessions: the SessionRepository (src/infrastructure/ports/storage.js), for the handshake and the session
// sweep, which make no domain decision (P5-D5 amendment D1a, as requireUser on HTTP); application: the use
// cases (src/application/index.js): joinDocument (U14) and checkLiveAccess (U15); log: src/infrastructure/log.js.
// 2f-4 (P2-F1): `realtime` (the RealtimeGateway), `metrics` and `collabConfig`/`timers` (tests) belong to the Yjs
// path: sync, update and the persist loop. They are optional so the handshake, join and sweep need none of them.
function createRealtimeHandlers({ sessions, application, log, realtime = null, metrics, collabConfig, timers }) {
  const collab = createCollabLoop({ application, log, metrics, config: collabConfig, timers });
  if (realtime) collab.attach(realtime);
  const bytesOf = (v) => (v instanceof Uint8Array ? v : v instanceof ArrayBuffer ? new Uint8Array(v) : null);
  const count = (name, arg) => (metrics && metrics[name] ? metrics[name](arg) : undefined);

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
  // U14 checks the session again, then the domain decides (P4-D5 socket path); the gateway stores canEdit
  // and acks exactly { ok: true } (pinned by frozen tests; 4d point 1). The one socket mapping (P5-D3):
  //   not_found, not_member (and a missing session, U14's not_found)  -> { error: "not_found" }
  //   any other domain error (invalid_stored_state)                   -> "not_found", logged kind="invariant"
  //   anything else (storage)                                         -> "unavailable", logged kind="storage"
  // An invariant breach answers "not_found": the page works without real-time, its GET answers the 500.
  async function onJoin(connection, msg) {
    const docId = msg && msg.docId;
    if (typeof docId !== 'string' || !uuidPattern.test(docId)) {
      return { error: 'not_found' };
    }
    try {
      const { canEdit } = await application.joinDocument({ tokenHash: connection.tokenHash, docId });
      return { ok: true, canEdit };
    } catch (err) {
      if (err && (err.code === 'not_found' || err.code === 'not_member')) {
        return { error: 'not_found' };
      }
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
  // `gateway` must be the RealtimeGateway the application was built with (server.js and the test app pass
  // the same object): the session disconnects go through it, U15's through the application's (5d review 2).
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
    // Then the access re-check (U15, P4-D7c 7c-6 (b)), only after the session lookup succeeded: with Redis
    // down an access change reaches only the local replica, so this bounds a missed revoke to one interval.
    // A failed lookup disconnects nobody (P2-D3c).
    let result;
    try {
      result = await application.checkLiveAccess({ connections: connections.filter((c) => live.has(c.tokenHash)) });
    } catch (err) {
      log.error('access sweep skipped', storageCause(err), 'storage');
      return;
    }
    if (result.disconnected > 0) {
      log('info', { msg: 'access sweep', disconnected: result.disconnected });
    }
  }

  // sync { docId, sv } -> { ok: true, update, stateVector, generation, frozen } | { error }. Only from a connection that
  // joined the document. A replica at its open-document cap first releases its least recently used clean document.
  async function onSync(connection, msg) {
    const sv = msg && bytesOf(msg.sv);
    if (!msg || typeof msg.docId !== 'string' || !uuidPattern.test(msg.docId) || !sv || !connection.inDoc(msg.docId)) {
      return { error: 'not_found' };
    }
    const docId = msg.docId.toLowerCase();
    try {
      let r = await application.syncDocument({ docId, stateVector: sv });
      if (!r.ok && r.reason === 'busy' && (await collab.evictOne())) {
        r = await application.syncDocument({ docId, stateVector: sv });
      }
      if (!r.ok) {
        if (r.reason === 'busy') count('collabRejected', 'busy');
        return { error: r.reason };
      }
      collab.track(docId);
      return { ok: true, update: r.update, stateVector: r.stateVector, generation: r.generation, frozen: r.frozen };
    } catch (err) {
      log.error('storage error', storageCause(err), 'storage');
      return { error: 'unavailable' };
    }
  }

  // update { docId, update } -> { ok: true, relay: { docId, update } } | { error }. The right is the one stored at join; no storage access.
  async function onUpdate(connection, msg) {
    const update = msg && bytesOf(msg.update);
    if (!msg || typeof msg.docId !== 'string' || !uuidPattern.test(msg.docId) || !update || !connection.inDoc(msg.docId)) {
      count('collabUpdate', 'not_found');
      return { error: 'not_found' };
    }
    const docId = msg.docId.toLowerCase();
    if (collab.isReleasing(docId)) {
      return { error: 'not_found' }; // the document is being released: the client syncs again and loses nothing
    }
    if (collab.dirtyBytes() >= collab.dirtyBytesCap) {
      count('collabRejected', 'cap');
      return { error: 'busy' };
    }
    const r = await application.applyUpdate({ docId, update, canEdit: connection.canEdit(docId) });
    count('collabUpdate', r.ok ? 'ok' : r.reason);
    if (!r.ok) return { error: r.reason };
    collab.touch(docId, connection.userId, update.length);
    return { ok: true, relay: { docId, update: r.relay } };
  }

  return { authenticate, onJoin, onEdit, onSync, onUpdate, sweep, collab, flushCollab: () => collab.flushAll() };
}

module.exports = { createRealtimeHandlers };
