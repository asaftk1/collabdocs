// Abstraction layer: the storage interfaces (P3-D2, 2A-S). Documentation only, no runtime code (P3-D6).
// The executable definition is the shared contract files in tests/contract/, which run against both
// implementations: src/infrastructure/adapters/postgres.js (production) and tests/fakes/memory-storage.js (unit tests).
//
// Rules for every implementation:
// - The repository knows no business rule (who may do what, versions, revisions): the domain decides
//   (src/domain/), the handler passes plain values in and out (Phase 4, P4-D7b).
// - Every failure of the storage itself rejects with StorageUnavailableError (src/infrastructure/errors.js), keeping the
//   original error as its cause. Expected outcomes (no row, an email conflict) are null, never an error.

/**
 * @typedef {Object} Document
 * @property {string} id
 * @property {string} title
 * @property {string} content
 * @property {number} version
 * @property {string} ownerId
 * @property {Date} createdAt
 * @property {Date} updatedAt
 */

/**
 * @typedef {Object} DocumentSummary
 * @property {string} id
 * @property {string} title
 * @property {Date} updatedAt
 */

/**
 * Phase 4 (P4-D7b 7b-1): plain-data methods for the domain layer. Repositories never import the domain; the
 * handler builds the Document with Document.load(state) and passes plain values back. They replaced the
 * owner-conditioned Phase 3 methods (list, findOne, updateWhere, deleteWhere; removed in 4c and 4d).
 * Every stored time of a document, grant or revision is the app-supplied `now` (a Date), never the
 * database's clock, so createdAt <= updatedAt always holds (approved 2026-11-19, point 6).
 *
 * @typedef {Object} Grant
 * @property {string} userId
 * @property {'editor'|'viewer'} level
 * @property {Date} grantedAt
 *
 * The state Document.load() takes (src/domain/document.js); collaborators ordered by grantedAt, then userId.
 * @typedef {Object} DocumentState
 * @property {string} id
 * @property {string} title
 * @property {string} ownerId
 * @property {string} content
 * @property {number} version
 * @property {Date} createdAt
 * @property {Date} updatedAt
 * @property {Grant[]} collaborators
 * @property {number|null} lastRevisionNumber
 * @property {Date|null} lastRevisionAt
 * @property {number|null} lastRevisionVersion
 * @property {string|null} lastSavedBy
 *
 * @typedef {Object} RevisionRow
 * @property {string} docId
 * @property {number} number
 * @property {string} [content]   Absent in revisions.list().
 * @property {string|null} savedBy
 * @property {'baseline'|'checkpoint'|'before_restore'|'restore'} kind
 * @property {number|null} restoredFrom
 * @property {number} docVersion
 * @property {Date} createdAt
 *
 * A grant change returned by changeAccess's decide(): grant (insert or replace) or revoke; null writes nothing.
 * @typedef {{ grant: Grant } | { revoke: string } | null} AccessChange
 *
 * @typedef {Object} DocumentRepository
 * @property {(doc: { id: string, title: string, ownerId: string, now: Date }) => Promise<Document>} create
 *   createdAt = updatedAt = now; lastSavedBy = the owner. A title that breaks the title rule is a storage error.
 * @property {(id: string) => Promise<DocumentState|null>} load
 *   The row, its grants and the revision summary in one query.
 * @property {(s: { id: string, expectedVersion: number, content: string, savedBy: string, now: Date,
 *   revisions: RevisionRow[] }) => Promise<(Document & { lastSavedBy: string, lastRevisionNumber: number|null,
 *   lastRevisionAt: Date|null, lastRevisionVersion: number|null })|null>} saveContent
 *   One statement: the conditional write (version = expectedVersion; version + 1, updatedAt = now) and the
 *   0-2 revision rows, all or nothing. The revision summary is set from the last row given. Returns the new
 *   values, or null when the version no longer matches or the document is gone (no revision is written then).
 * @property {(s: { id: string, expectedVersion: number, content: string, savedBy: string, now: Date,
 *   revisions: RevisionRow[], ydoc?: Buffer, expectedGeneration?: number }) => Promise<(Document & { lastSavedBy: string,
 *   lastRevisionNumber: number|null, lastRevisionAt: Date|null, lastRevisionVersion: number|null, generation?: number })|null>} saveContent
 *   2f-2 (P2-F1): `ydoc` and `expectedGeneration` are optional and go together. WITH `ydoc` (the Yjs persist, and
 *   PUT and restore, which go through the engine) the stored ydoc is replaced, the write also requires
 *   generation = expectedGeneration (a mismatch returns null and writes nothing), and the result carries the
 *   `generation`. A ydoc without expectedGeneration is a programming error (TypeError). WITHOUT `ydoc` the stored
 *   ydoc is set to NULL and the generation is unchanged: this is the content-only write of the Phase 4-5 code
 *   and of old code after a rollback; the open-time check then finds no ydoc and rebuilds (compact below). From
 *   2f-4 no production caller omits ydoc; the method keeps the behaviour so a rollback stays safe.
 * @property {(s: { id: string, expectedVersion: number, expectedGeneration: number, ydoc: Buffer }) =>
 *   Promise<{ version: number, generation: number }|null>} compact
 *   2f-2 (P2-F3): replaces the ydoc with a rebuilt one and adds 1 to the generation, in one
 *   compare-and-set on (version, generation); content, updatedAt, lastSavedBy and version do not change (it is not
 *   a user edit, and the generation alone invalidates every in-flight persist or PUT; 2f-4 amendment). Used by compaction and by the open-time rebuild (a NULL ydoc, or one that no longer matches `content`).
 *   null when either value no longer matches or the document is gone. Two replicas rebuilding at once: one wins.
 * @property {(id: string, known?: { version: number, generation: number }) => Promise<
 *   { unchanged: true, version: number, generation: number } |
 *   { unchanged: false, content: string, ydoc: Buffer|null, version: number, generation: number } | null>} loadCollab
 *   2f-2 (P2-F1 D1): what the persist tick and the open read; no grants, no revision summary. When `known` (what
 *   this replica last wrote) equals the stored version and generation, neither content nor the ydoc bytes are read
 *   (`unchanged: true`). null when the document does not exist. `load` does not return ydoc or generation: the
 *   document state and the API shapes never carry them.
 * @property {(id: string, decide: (state: DocumentState) => AccessChange) => Promise<{ change: AccessChange }|null>} changeAccess
 *   Under a row lock on the document: loads the state, calls decide (synchronous: the domain call), writes the
 *   change it returns. null when the document does not exist (decide is not called). An error thrown by decide
 *   is passed through unchanged and nothing is written.
 * @property {(id: string) => Promise<boolean>} delete
 *   Grants and revisions go with the document. false when there was none.
 * @property {(userId: string) => Promise<DocumentSummary[]>} listForUser
 *   Documents the user owns or holds a grant on, newest updatedAt first (P4-D7b 7b-2, L1).
 * @property {(id: string) => Promise<Array<Grant & { email: string }>>} listAccess
 * @property {(pairs: Array<{ docId: string, userId: string }>) => Promise<Array<{ docId: string, userId: string,
 *   level: 'owner'|'editor'|'viewer'|null }>>} levelsFor
 *   The current level of each pair in ONE query (the sweep's access re-check, P4-D7c 7c-6 (b)); null when the
 *   user has no access or the document is gone.
 *
 * @typedef {Object} RevisionRepository
 * @property {(docId: string) => Promise<RevisionRow[]>} list   Newest first, without content.
 * @property {(docId: string, number: number) => Promise<RevisionRow|null>} get
 */

/**
 * A session is live while its expiry is strictly in the future ("not expired" is part of what a
 * session is, so it is a fixed method, not a condition).
 * @typedef {Object} SessionRepository
 * @property {(s: { tokenHash: string, userId: string, maxAgeSeconds: number, workosSessionId: string|null }) => Promise<void>} create
 * @property {(tokenHash: string) => Promise<{ userId: string }|null>} findLive
 * @property {(tokenHashes: string[]) => Promise<Set<string>>} liveTokenHashes
 *   The live ones among the given hashes, in one storage call (the session sweep).
 * @property {(tokenHash: string) => Promise<{ workosSessionId: string|null }|null>} deleteByTokenHash
 * @property {(userId: string) => Promise<void>} deleteExpiredForUser
 */

/**
 * @typedef {Object} UserRepository
 * @property {(workosUserId: string) => Promise<{ id: string }|null>} findByWorkosId
 * @property {(u: { id: string, email: string, workosUserId: string }) => Promise<string|null>} createIfAbsent
 *   The new id, or null when the id, the email or the WorkOS id is already taken (nothing is written).
 * @property {(id: string) => Promise<{ id: string, email: string }|null>} findById
 * @property {(email: string) => Promise<{ id: string, email: string }|null>} findByEmail
 *   Compared in lower case (emails are stored lower-case). Phase 4 (P4-D7b 7b-1).
 */

/**
 * What the composition root builds and passes to createApp (P3-D5).
 * @typedef {Object} Storage
 * @property {DocumentRepository} documents
 * @property {SessionRepository} sessions
 * @property {UserRepository} users
 * @property {RevisionRepository} revisions
 * @property {() => number} poolWaiting
 *   Requests waiting for a storage connection now (read-only; the db_pool_waiting gauge, P4-D7b 7b-5).
 * @property {() => Promise<void>} ping   Rejects when the storage does not answer.
 * @property {() => Promise<void>} close
 */
