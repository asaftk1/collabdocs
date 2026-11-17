// Real-time handlers (P3-D2, 2A-R): the rules of the real-time channel, with no library import. The gateway
// (src/adapters/socketio.js) calls them and sends their answers unchanged (P2-D3, P2-D3b, P2-D3c, C9).
// The server only relays edits; it never applies them. Persistence stays the REST PUT (version/409).
const { storageCause } = require('../errors');
const { readToken, sha256 } = require('../http/middleware/session');
const { uuidPattern } = require('../http/routes/docs');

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

// sessions, documents: the repositories (src/ports/storage.js); log: src/log.js.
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

  // join { docId } -> { ok: true } | { error: "not_found" } | { error: "unavailable" }.
  // Ownership and the session are checked again here (AC4): another user's document is "not_found".
  // Two repository calls (P3-B): the session is still live, then the document with the owner condition.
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
      const doc = await documents.findOne({ id: docId, ownerId: session.userId });
      if (!doc) {
        return { error: 'not_found' };
      }
    } catch (err) {
      log.error('storage error', storageCause(err), 'storage');
      return { error: 'unavailable' };
    }
    return { ok: true };
  }

  // edit { docId, base, from, to, text }: relayed to the other members of the document, only from a
  // connection that joined it. No storage access, so relaying keeps working during a database outage.
  function onEdit(connection, msg) {
    if (!msg || typeof msg.docId !== 'string' || !connection.inDoc(msg.docId)) {
      return null;
    }
    const { docId, base, from, to, text } = msg;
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
  }

  return { authenticate, onJoin, onEdit, sweep };
}

module.exports = { createRealtimeHandlers };
