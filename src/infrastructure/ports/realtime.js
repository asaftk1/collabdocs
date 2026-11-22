// Abstraction layer: the real-time interface (P3-D2, 2A-R). Documentation only, no runtime code (P3-D6).
// Implemented by src/infrastructure/adapters/socketio.js (production) and tests/fakes/memory-realtime.js (unit tests).
//
// The gateway only moves messages. Every rule (who may connect, who may join a document, which edits are
// valid, which sockets the sweep closes) lives in the library-free handlers of src/web/realtime/handlers.js,
// which the gateway calls and whose answers it sends unchanged.

/**
 * What the gateway knows about one connection, as passed to the handlers.
 * @typedef {Object} Connection
 * @property {string} userId
 * @property {string} tokenHash   SHA-256 of the session token.
 * @property {(docId: string) => boolean} inDoc   Whether this connection has joined the document.
 * @property {(docId: string) => boolean} canEdit   The edit right stored when the connection joined the
 *   document (Phase 4, P4-D5 socket path; 4d point 1). False if it has not joined.
 */

/**
 * The handlers the gateway calls (src/web/realtime/handlers.js).
 * @typedef {Object} RealtimeHandlers
 * @property {(request: { headers: Object }) => Promise<{ ok: true, userId: string, tokenHash: string } | { ok: false, code: 'unauthorized'|'unavailable' }>} authenticate
 *   The handshake. A rejection is sent to the client as an error whose data is { code }.
 * @property {(connection: Connection, msg: any) => Promise<{ ok: true, canEdit: boolean } | { error: 'not_found'|'unavailable' }>} onJoin
 *   On { ok: true, canEdit } the gateway adds the connection to the document's audience, stores canEdit for
 *   it, and acks exactly { ok: true } (canEdit never reaches the client; frozen tests pin the ack). An error
 *   answer is sent unchanged as the ack. A join without an ack function is ignored (no handler call).
 * @property {(connection: Connection, msg: any) => ({ docId: string, base: string, from: number, to: number, text: string } | null)} onEdit
 *   Synchronous and storage-free. A non-null result is relayed to everyone in the document except the sender.
 */

/**
 * @typedef {Object} RealtimeGateway
 * @property {(httpServer: Object, handlers: RealtimeHandlers) => void} attach
 * @property {(docId: string, event: string, payload: Object) => void} broadcastToDoc
 *   To everyone who joined the document, the sender included (used for "saved"); never awaited.
 * @property {(tokenHash: string) => void} disconnectSession   On every replica (through the fan-out).
 * @property {(docId: string, userId?: string) => void} disconnectFromDoc
 *   Phase 4 (P4-D7c 7c-6): closes one user's sockets on the document, or everyone's without userId, on every
 *   replica (through the fan-out). The whole socket is closed (4d point 5); the client reconnects and joins
 *   again, and join decides anew.
 * @property {() => Array<{ id: string, tokenHash: string, userId: string, docs: Array<{ docId: string, canEdit: boolean }> }>} localConnections
 *   This replica's connections, with the documents each joined and the edit right stored at join (4d point 4).
 * @property {(ids: string[]) => void} disconnectLocal
 * @property {() => number} connectionCount   Live count on this replica (the ws_connections gauge).
 * @property {() => Promise<void>} close   Closes the connections and the HTTP server.
 */
