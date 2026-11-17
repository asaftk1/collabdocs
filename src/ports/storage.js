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
 */

/**
 * What the composition root builds and passes to createApp (P3-D5).
 * @typedef {Object} Storage
 * @property {DocumentRepository} documents
 * @property {SessionRepository} sessions
 * @property {UserRepository} users
 * @property {() => Promise<void>} ping   Rejects when the storage does not answer.
 * @property {() => Promise<void>} close
 */
