// Real-time adapter for Socket.IO (P3-D2, 2A-R): implements RealtimeGateway (src/ports/realtime.js).
// The only file of the app that imports socket.io (AC5). It translates Socket.IO events into calls to the
// library-free handlers (src/realtime/handlers.js) and sends their answers unchanged.
// Websocket transport only (no long-polling, so nginx needs no sticky sessions). One room per document
// ("doc:<id>") and one per session ("session:<token hash>", for logout).
const { Server } = require('socket.io');

// The handshake rejection the client sees: the same message and data.code as in Phase 2.
function rejection(code) {
  const err = new Error(code === 'unavailable' ? 'Storage unavailable' : 'Authentication required');
  err.data = { code };
  return err;
}

// fanout: optional { adapter } from src/adapters/redis-fanout.js (cross-replica delivery through Redis).
function createSocketIoGateway({ fanout = null } = {}) {
  let io = null;

  function view(socket) {
    return {
      userId: socket.data.userId,
      tokenHash: socket.data.tokenHash,
      inDoc: (docId) => socket.rooms.has('doc:' + docId)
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
        next();
      });

      io.on('connection', (socket) => {
        socket.join('session:' + socket.data.tokenHash);

        socket.on('join', async (msg, ack) => {
          if (typeof ack !== 'function') {
            return;
          }
          const answer = await handlers.onJoin(view(socket), msg);
          if (answer.ok) {
            socket.join('doc:' + msg.docId);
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

    // C7: the session's sockets are closed on every replica (through Redis when it is up).
    disconnectSession(tokenHash) {
      io.in('session:' + tokenHash).disconnectSockets(true);
    },

    localConnections() {
      return [...io.of('/').sockets.values()].map((s) => ({ id: s.id, tokenHash: s.data.tokenHash }));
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
