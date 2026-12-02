// In-memory implementation of RealtimeGateway (src/ports/realtime.js), for unit tests only (P3-D4; never
// shipped). It calls the same handlers as src/adapters/socketio.js and moves messages between simulated
// clients in the same way: an ack is required for join, "saved"-style broadcasts reach everyone in the
// document, an accepted edit reaches everyone in the document except the sender.
let nextId = 0;

function createMemoryRealtime() {
  let handlers = null;
  const clients = new Map(); // id -> client
  const broadcasts = []; // { docId, event, payload }
  const disconnectedSessions = []; // token hashes
  const disconnectedIds = [];
  const disconnectedFromDoc = []; // { docId, userId }
  const updates = []; // 2f-4: binary broadcasts of broadcastUpdateToDoc { docId, event, payload }
  const localBroadcasts = []; // 2f-4: broadcastLocalToDoc { docId, event, payload }
  let memberCount = 0; // 2f-4: what clusterMemberCount answers (a number, or null for unknown); tests set it

  function view(client) {
    return {
      userId: client.userId,
      tokenHash: client.tokenHash,
      inDoc: (docId) => client.docs.has(docId.toLowerCase()),
      canEdit: (docId) => client.rights.get(docId.toLowerCase()) === true
    };
  }

  function deliver(docId, event, payload, except) {
    for (const client of clients.values()) {
      if (client !== except && client.docs.has(docId)) {
        client.received.push({ event, payload });
      }
    }
  }

  function deliverBinary(docId, event, payload, except) {
    for (const client of clients.values()) {
      if (client !== except && client.docs.has(docId)) {
        client.receivedUpdates.push({ event, payload });
      }
    }
  }

  function remove(client) {
    clients.delete(client.id);
    client.connected = false;
  }

  const gateway = {
    attach(_httpServer, h) {
      handlers = h;
    },

    // A simulated client handshake: the request is { headers }. Resolves to a client, or to
    // { rejected: code } when the handshake is refused.
    async connect(request) {
      const result = await handlers.authenticate(request);
      if (!result.ok) {
        return { rejected: result.code };
      }
      const client = {
        id: 'mem-' + ++nextId,
        userId: result.userId,
        tokenHash: result.tokenHash,
        docs: new Set(),
        rights: new Map(), // docId -> canEdit, stored at join (Phase 4)
        received: [],
        receivedUpdates: [], // 2f-4: events that carry Yjs bytes (update, reset)
        connected: true,
        // join without an ack function is ignored (no handler call), as in the Socket.IO adapter.
        async join(msg, { ack = true } = {}) {
          if (!ack) {
            return undefined;
          }
          // One canonical (lower-case) id, as in the Socket.IO adapter (4d review 1).
          const docId = msg && typeof msg.docId === 'string' ? msg.docId.toLowerCase() : null;
          const answer = await handlers.onJoin(view(client), { ...msg, docId });
          if (!answer.ok) {
            return answer;
          }
          client.docs.add(docId);
          client.rights.set(docId, answer.canEdit === true);
          return { ok: true }; // the ack is exactly { ok: true }, as in the Socket.IO adapter
        },
        // 2f-4: Yjs sync and update, as the Socket.IO adapter does them.
        async sync(msg) {
          return handlers.onSync(view(client), msg);
        },
        async update(msg) {
          const answer = await handlers.onUpdate(view(client), msg);
          if (answer.ok) {
            deliverBinary(answer.relay.docId, 'update', answer.relay, client);
            return { ok: true };
          }
          return answer;
        },
        edit(msg) {
          const relay = handlers.onEdit(view(client), msg);
          if (relay) {
            deliver(relay.docId, 'edit', relay, client);
          }
          return relay;
        }
      };
      clients.set(client.id, client);
      return client;
    },

    broadcastToDoc(docId, event, payload) {
      broadcasts.push({ docId, event, payload });
      deliver(docId, event, payload, null);
    },

    // Binary messages go to `receivedUpdates` of each client, not to `received` (the JSON events of Phase 2-5 keep their meaning).
    broadcastUpdateToDoc(docId, event, payload) {
      updates.push({ docId, event, payload });
      deliverBinary(docId, event, payload, null);
    },

    broadcastLocalToDoc(docId, event, payload) {
      localBroadcasts.push({ docId, event, payload });
      deliverBinary(docId, event, payload, null);
    },

    async clusterMemberCount() {
      return memberCount;
    },

    setMemberCount(n) {
      memberCount = n;
    },

    disconnectSession(tokenHash) {
      disconnectedSessions.push(tokenHash);
      for (const client of [...clients.values()]) {
        if (client.tokenHash === tokenHash) {
          remove(client);
        }
      }
    },

    disconnectFromDoc(docId, userId) {
      disconnectedFromDoc.push({ docId, userId });
      for (const client of [...clients.values()]) {
        if (client.docs.has(docId) && (!userId || client.userId === userId)) {
          remove(client);
        }
      }
    },

    localConnections() {
      return [...clients.values()].map((c) => ({
        id: c.id,
        tokenHash: c.tokenHash,
        userId: c.userId,
        docs: [...c.rights].map(([docId, canEdit]) => ({ docId, canEdit }))
      }));
    },

    disconnectLocal(ids) {
      for (const id of ids) {
        const client = clients.get(id);
        if (client) {
          disconnectedIds.push(id);
          remove(client);
        }
      }
    },

    connectionCount() {
      return clients.size;
    },

    async close() {
      for (const client of [...clients.values()]) {
        remove(client);
      }
    },

    // Test inspection.
    broadcasts,
    updates,
    localBroadcasts,
    disconnectedSessions,
    disconnectedIds,
    disconnectedFromDoc
  };
  return gateway;
}

module.exports = { createMemoryRealtime };
