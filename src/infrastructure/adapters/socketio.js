// Real-time adapter for Socket.IO (P3-D2, 2A-R): implements RealtimeGateway (src/infrastructure/ports/realtime.js).
// The only file of the app that imports socket.io (AC5). It translates Socket.IO events into calls to the
// library-free handlers (src/web/realtime/handlers.js) and sends their answers unchanged.
// Websocket transport only (no long-polling, so nginx needs no sticky sessions). One room per document
// ("doc:<id>"), one per session ("session:<token hash>", for logout) and, since Phase 4, one per document and
// user ("doc:<id>:user:<userId>", for disconnectFromDoc; 4d point 2). The edit right stored at join is kept
// on the socket (socket.data.rights, 4d point 1).
const { Server } = require('socket.io');

// The handshake rejection the client sees: the same message and data.code as in Phase 2.
function rejection(code) {
  const err = new Error(code === 'unavailable' ? 'Storage unavailable' : 'Authentication required');
  err.data = { code };
  return err;
}

// fanout: optional { adapter } from src/infrastructure/adapters/redis-fanout.js (cross-replica delivery through Redis).
function createSocketIoGateway({ fanout = null } = {}) {
  let io = null;

  function view(socket) {
    return {
      userId: socket.data.userId,
      tokenHash: socket.data.tokenHash,
      inDoc: (docId) => socket.rooms.has('doc:' + docId.toLowerCase()),
      canEdit: (docId) => socket.data.rights[docId.toLowerCase()] === true
    };
  }

  return {
    attach(httpServer, handlers) {
      io = new Server(httpServer, { transports: ['websocket'], pingInterval: 25000, pingTimeout: 20000 });

      io.use(async (socket, next) => {
        const result = await handlers.authenticate(socket.request);
        if (!result.ok) {
          return next(rejection(result.code));
        }
        socket.data.userId = result.userId;
        socket.data.tokenHash = result.tokenHash;
        socket.data.rights = {};
        next();
      });

      io.on('connection', (socket) => {
        socket.join('session:' + socket.data.tokenHash);

        socket.on('join', async (msg, ack) => {
          if (typeof ack !== 'function') {
            return;
          }
          // One canonical id (uuids are case-insensitive): rooms, rights and disconnectFromDoc agree (4d review 1).
          const docId = msg && typeof msg.docId === 'string' ? msg.docId.toLowerCase() : null;
          // The per-user room is joined BEFORE the access check, so an access change that lands while the
          // check runs still reaches this socket (4d review 2); it is left again if the join is refused.
          const userRoom = 'doc:' + docId + ':user:' + socket.data.userId;
          if (docId) socket.join(userRoom);
          const answer = await handlers.onJoin(view(socket), { ...msg, docId });
          if (!answer.ok || !socket.connected) {
            if (docId && !socket.data.rights[docId]) socket.leave(userRoom);
            return ack(answer.ok ? { error: 'not_found' } : answer);
          }
          socket.data.rights[docId] = answer.canEdit === true;
          socket.join('doc:' + docId);
          ack({ ok: true }); // exactly { ok: true }: the stored right never reaches the client
        });

        // 2f-4 (P2-F1): Yjs sync and updates. The handlers decide; an ack is required (without one the call is ignored).
        socket.on('sync', async (msg, ack) => {
          if (typeof ack !== 'function') return;
          ack(await handlers.onSync(view(socket), msg));
        });
        socket.on('update', async (msg, ack) => {
          if (typeof ack !== 'function') return;
          const answer = await handlers.onUpdate(view(socket), msg);
          if (answer.ok) {
            socket.to('doc:' + answer.relay.docId).emit('update', answer.relay);
            return ack({ ok: true });
          }
          ack(answer);
        });

        // Relayed to everyone in the room except the sender.
        socket.on('edit', (msg) => {
          const relay = handlers.onEdit(view(socket), msg);
          if (relay) {
            socket.to('doc:' + relay.docId).emit('edit', relay);
          }
        });
      });

      if (fanout) {
        io.adapter(fanout.adapter);
      }
    },

    // To everyone in the room, the sender included ("saved"). Not awaited by the caller.
    broadcastToDoc(docId, event, payload) {
      io.to('doc:' + docId).emit(event, payload);
    },

    // 2f-4. Binary Yjs payloads to the whole room on every replica (the replace of a PUT or a restore).
    broadcastUpdateToDoc(docId, event, payload) {
      io.to('doc:' + docId).emit(event, payload);
    },

    // 2f-4 (D1). This replica's sockets only (`io.local`): the persist tick's diff, and `reset`.
    broadcastLocalToDoc(docId, event, payload) {
      io.local.to('doc:' + docId).emit(event, payload);
    },

    // 2f-4 (P2-F3, O1). null = unknown. With Redis configured, the count needs both clients ready and an answer within 1 s.
    async clusterMemberCount(docId) {
      if (!io) return null;
      if (fanout && !(fanout.pub.isReady && fanout.sub.isReady)) return null;
      let timer;
      const timeout = new Promise((resolve) => { timer = setTimeout(() => resolve(null), 1000); });
      try {
        const sockets = await Promise.race([io.in('doc:' + docId).fetchSockets(), timeout]);
        return sockets === null ? null : sockets.length;
      } catch (err) {
        return null;
      } finally {
        clearTimeout(timer);
      }
    },

    // C7: the session's sockets are closed on every replica (through Redis when it is up).
    disconnectSession(tokenHash) {
      io.in('session:' + tokenHash).disconnectSockets(true);
    },

    // Phase 4 (P4-D7c 7c-6): one user's sockets on a document, or everyone's (no userId), on every replica
    // (through the fan-out when Redis is up). A disconnect closes the whole socket (4d point 5); the client
    // reconnects and joins again, and join decides anew.
    disconnectFromDoc(docId, userId) {
      io.in(userId ? 'doc:' + docId + ':user:' + userId : 'doc:' + docId).disconnectSockets(true);
    },

    localConnections() {
      return [...io.of('/').sockets.values()].map((s) => ({
        id: s.id,
        tokenHash: s.data.tokenHash,
        userId: s.data.userId,
        docs: Object.entries(s.data.rights).map(([docId, canEdit]) => ({ docId, canEdit }))
      }));
    },

    disconnectLocal(ids) {
      const sockets = io.of('/').sockets;
      for (const id of ids) {
        const socket = sockets.get(id);
        if (socket) {
          socket.disconnect(true);
        }
      }
    },

    connectionCount() {
      return io ? io.of('/').sockets.size : 0;
    },

    // Closes the sockets and the HTTP server.
    close() {
      return new Promise((resolve) => io.close(() => resolve()));
    }
  };
}

module.exports = { createSocketIoGateway };
