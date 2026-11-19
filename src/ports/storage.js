// Abstraction layer: the storage interfaces (P3-D2, 2A-S). Documentation only, no runtime code (P3-D6).
// The executable definition is the shared contract files in tests/contract/, which run against both
// implementations: src/adapters/postgres.js (production) and tests/fakes/memory-storage.js (unit tests).
//
// Rules for every implementation:
// - Conditions (`where`) are built by the handler (P3-B). They are equality only, on a fixed set of
//   fields per repository. An unknown field or an empty condition is a programming error: the call throws
//   a plain Error (it ends as a 503 through the route wrapper, never a 400).
// - The repository knows nothing about ownership or version conflicts: the handler puts `ownerId` and
//   `version` in the condition and the new version in the values.
// - Every failure of the storage itself rejects with StorageUnavailableError (src/errors.js), keeping the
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
 * Allowed condition fields: id, ownerId, version.
 * @typedef {{ id?: string, ownerId?: string, version?: number }} DocumentWhere
 */

/**
 * @typedef {Object} DocumentRepository
 * @property {(where: DocumentWhere) => Promise<DocumentSummary[]>} list
 *   Newest `updatedAt` first.
 * @property {(doc: { id: string, title: string, ownerId: string }) => Promise<Document>} create
 *   content '', version 1, createdAt = updatedAt = now.
 * @property {(where: DocumentWhere) => Promise<Document|null>} findOne
 * @property {(where: DocumentWhere, values: { content?: string, version?: number }) => Promise<Document|null>} updateWhere
 *   One atomic conditional write; sets updatedAt itself; null when no row matched.
 * @property {(where: DocumentWhere) => Promise<number>} deleteWhere
 *   The number of deleted rows.
 */

/**
 * Phase 4 (P4-D7b 7b-1): plain-data methods for the domain layer. Repositories never import the domain; the
 * handler builds the Document with Document.load(state) and passes plain values back. In 4b these sit next to
 * the owner-conditioned methods above, which 4c removes when the handlers switch (approved 2026-11-19).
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
 * @typedef {Object} DocumentRepositoryPhase4
 * @property {(doc: { id: string, title: string, ownerId: string, now?: Date }) => Promise<Document>} create
 *   (shared with Phase 3) createdAt = updatedAt = now; lastSavedBy = the owner. Without `now` (the Phase 3
 *   handler, until 4c) the adapter's own clock is used. A title that breaks the title rule is a storage error.
 * @property {(id: string) => Promise<DocumentState|null>} load
 *   The row, its grants and the revision summary in one query.
 * @property {(s: { id: string, expectedVersion: number, content: string, savedBy: string, now: Date,
 *   revisions: RevisionRow[] }) => Promise<(Document & { lastSavedBy: string, lastRevisionNumber: number|null,
 *   lastRevisionAt: Date|null, lastRevisionVersion: number|null })|null>} saveContent
 *   One statement: the conditional write (version = expectedVersion; version + 1, updatedAt = now) and the
 *   0-2 revision rows, all or nothing. The revision summary is set from the last row given. Returns the new
 *   values, or null when the version no longer matches or the document is gone (no revision is written then).
 * @property {(id: string, decide: (state: DocumentState) => AccessChange) => Promise<{ change: AccessChange }|null>} changeAccess
 *   Under a row lock on the document: loads the state, calls decide (synchronous: the domain call), writes the
 *   change it returns. null when the document does not exist (decide is not called). An error thrown by decide
 *   is passed through unchanged and nothing is written.
 * @property {(id: string) => Promise<boolean>} delete
 *   Grants and revisions go with the document. false when there was none.
 * @property {(userId: string) => Promise<DocumentSummary[]>} listForUser
 *   Documents the user owns or holds a grant on, newest updatedAt first (P4-D7b 7b-2, L1).
 * @property {(id: string) => Promise<Array<Grant & { email: string }>>} listAccess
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
