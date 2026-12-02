// Abstraction layer: the collaborative-editing engine (P2-F1 part a, P2-F3). Documentation only, no runtime code.
// The only adapter is src/infrastructure/adapters/yjs.js, the only file that imports `yjs`; the interface uses
// only Uint8Array and plain values, so the application layer never sees a library type. The executable
// definition is the engine contract test, tests/unit/collab-engine.test.js (T-U3).
//
// The engine holds the merged document of every OPEN document in memory. It does no I/O and has no timers:
// the persist loop, the storage calls and the eviction rules belong to the use cases (P2-F1 PL-1, PL-4).
// A method called for a document that is not open throws (a programming error); bad bytes from a client never
// throw: apply answers { ok: false, reason: 'malformed' }.
//
// Limits (P2-F1 c, D4): an update over 262,144 bytes, or one that would push the text over 102,400 bytes
// (currentBytes + insertedBytes, counting the new characters of the update only, so a replayed update counts
// once), is refused before it is applied. An update may carry only text content: inserts into the root text
// and deletes; anything else (other shared types, embeds, formats) is 'malformed'.

/**
 * @typedef {Uint8Array} Bytes
 *
 * @typedef {Object} CollabEngine
 * @property {(text: string, generation: number) => Bytes} seed
 *   Pure. The state of a fresh document holding `text`, built with a fixed client id derived from
 *   `generation`: the same text and generation give identical bytes on every replica, and the seed of one
 *   generation never collides with the lineage of another (P2-F3).
 * @property {(docId: string, stored: { ydoc: Bytes|null, content: string, generation: number }) =>
 *   { status: 'ready' } | { status: 'rebuild', seed: Bytes, generation: number }} open
 *   Builds the in-memory document if it is not open (idempotent). When `ydoc` is null (every document before
 *   its first open for editing), cannot be read, or its text differs from `content` (an old replica or a
 *   rollback wrote content only), nothing is opened and the answer is a rebuild: `seed` is seed(content,
 *   generation + 1). The caller stores it with storage.compact and, if that wins, calls open again with the
 *   new values; if it loses, it reloads and opens what is stored (P2-F1 D3, amended 2f-3).
 * @property {(docId: string) => void} close   Drops an open document from memory (idempotent).
 * @property {(docId: string, clientStateVector: Bytes) => { update: Bytes, stateVector: Bytes }} sync
 *   What this replica has and the client lacks, plus this replica's state vector (the client then sends what
 *   the server lacks). An unreadable state vector counts as empty.
 * @property {(docId: string, update: Bytes) => { ok: true, relay: Bytes } | { ok: false, reason: 'too_large'|'malformed' }} apply
 * @property {(docId: string) => { ydoc: Bytes, content: string, textBytes: number }} snapshot   For a persist.
 * @property {(docId: string, stored: Bytes) => { ydoc: Bytes, content: string, diff: Bytes }} mergeStored
 *   Merges the stored state into the in-memory one; `diff` is what the merge added, for the local clients (2f-4, D1); commutative, so a lost compare-and-set is retried by merging
 *   again. Throws when `stored` cannot be read (the caller logs and counts it).
 * @property {(docId: string, text: string) => Bytes} replaceText
 *   One transaction (delete all, insert): used by PUT and by restore; returns the update to relay.
 * @property {() => number} openCount   Open documents (a gauge).
 * @property {() => number} openBytes
 *   Sum of the encoded ydoc sizes of the open documents, as of each document's last open, snapshot or merge
 *   (collab_open_ydoc_bytes; the 48 MiB budget, P2-F3).
 */
