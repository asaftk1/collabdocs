# Phase 5 plan (APPROVED by the architect on 2026-11-22; implementation not started)

Phase 5 = the Application layer (use cases, DTOs, error mapping, consuming the domain events). Inputs: `phase4-summary.md`, `architecture-decisions.md`, the worksheet. Ids in this file: FRn/NFRn/ACn are Phase 5 ids; earlier ids carry their prefix (P4-, P3-, P2-).

## 1. Decision order (draft, as corrected by the architect 2026-11-22)
D1 use case boundaries -> D2 DTOs -> D3 error mapping (default: error bodies byte-identical) -> D4 side-effect coordination (including phantom events / outbox, and the P4-D5 5a transaction exception) -> D5 `src/application/` and the merged import-rule test -> D6 freeze the Phase 4 test files (after D5, because the merge touches `architecture.test.js`, `domain-boundary.test.js`, `layer-rules.test.js`) -> D7 P3-A revisit.

## 2. D1 audit: every handler as built (facts from the code at `846a594` + the uncommitted DEL-1 change, which touches only `public/doc.html`)

Common to every `/api/docs` route (mounted by `createApp`): session check, JSON-only check, body parser before the handler; the handler is wrapped in `route()`; errors go to `errorMapper` (`src/web/http/middleware/error-mapper.js`), which maps `DomainError` codes and typed `AppError`s to HTTP in one table. `res.locals.saveConflict` is read by the access log and the Prometheus adapter (the `doc_save_conflicts_total` metric).

Legend: **In** = input-format checks done in the web layer; **Load** = repository reads; **Domain** = domain calls; **Write** = repository writes and their atomic unit; **Effects** = real-time calls and metric flags; **Events** = what the domain method pushes (all are dropped today: nobody calls `pullEvents()`); **Out** = response shape built in the handler.

### 2.1 Document routes (`src/web/http/routes/docs.js`)

| # | Route | In | Load | Domain | Write (atomic unit) | Effects | Events emitted | Out |
|---|---|---|---|---|---|---|---|---|
| H1 | `GET /api/docs` | - | `documents.listForUser(userId)` | none | - | - | - | `[{ id, title, updatedAt }]` (mapped inline) |
| H2 | `POST /api/docs` | none in the handler (the title rule is the domain's) | - | `Document.create({ id: randomUUID, title, creatorId, now })`, `toRecord()` | `documents.create` (one row) | - | `DocumentCreated` | 201, `toDoc(created)` from the stored row |
| H3 | `GET /api/docs/:id` | `checkId` | `documents.load` -> `Document.load` | `assertCan(user, 'read')` | - | - | - | `toDoc(doc)` (from the aggregate) |
| H4 | `PUT /api/docs/:id` | `checkId`; `content` is a string; `checkVersion` | `documents.load` -> `Document.load` | `save(user, content, version, now)` -> 0-2 revision rows | `documents.saveContent` = one CTE statement: conditional update + revision rows (P4-D5 5a) | on `stale_version`: `res.locals.saveConflict = { shared }`; on a lost write: `afterLostWrite` (reload, `assertCan('edit')`, `saveConflict`, 409); on success: `realtime.broadcastToDoc(id, 'saved', { docId, version, hash: sha256(content) })`, not awaited, after the write returned | `DocumentSaved { version, revisionNumber }` | `toDoc(saved)` |
| H5 | `DELETE /api/docs/:id` | `checkId` | `documents.load` -> `Document.load` | `delete(user, now)` | `documents.delete` (grants and revisions cascade); false -> 404 | `realtime.disconnectFromDoc(id)` (all users), after the delete returned | `DocumentDeleted` | 204 |
| H6 | `GET /api/docs/:id/access/me` | `checkId` | load -> `Document.load` | `assertCan('read')`, `levelOf(user)` | - | - | - | `{ level }` |
| H7 | `GET /api/docs/:id/access` | `checkId` | load -> `Document.load`; then `documents.listAccess(id)` (joins emails) | `assertCan('viewAccess')` | - | - | - | `[{ userId, email, level, grantedAt }]` (mapped inline) |
| H8 | `PUT /api/docs/:id/access` | `checkId`; `email` non-empty string | `users.findByEmail(email)` before the lock; then inside `changeAccess`: state under `FOR UPDATE` -> `Document.load` | inside `decide`: `levelOf(target)`, `share(actor, targetId|null, level, now)`, read of `doc.collaborators` | `documents.changeAccess(id, decide)`: BEGIN, `SELECT ... FOR UPDATE`, decide, write grant, COMMIT | if the level changed (not a new grant, not a same-level no-op): `realtime.disconnectFromDoc(id, userId)` after COMMIT | `CollaboratorAdded` or `CollaboratorLevelChanged` (none on a same-level re-grant); **pushed on an aggregate built inside `decide`, so they cannot be pulled after the call today** | 200 `{ userId, email, level, grantedAt }` |
| H9 | `DELETE /api/docs/:id/access/me` | `checkId` | inside `changeAccess` | inside `decide`: `leave(user, now)` | `changeAccess` -> `{ revoke }` or nothing | `realtime.disconnectFromDoc(id, user)` **always** (also when nothing was removed) | `CollaboratorRemoved { removedBy: 'self' }` (inside `decide`) | 204 |
| H10 | `DELETE /api/docs/:id/access/:userId` | `checkId`, `checkUserId` | inside `changeAccess` | inside `decide`: `unshare(actor, target, now)` | `changeAccess` -> `{ revoke }` or nothing | `realtime.disconnectFromDoc(id, target)` only if `result.change` | `CollaboratorRemoved { removedBy: 'owner' }` (inside `decide`) | 204 |
| H11 | `GET /api/docs/:id/revisions` | `checkId` | load -> `Document.load`; then `revisions.list(id)` | `assertCan('history')` | - | - | - | `[{ number, kind, restoredFrom, docVersion, createdAt, byMe }]` (`byMe` computed from `savedBy`) |
| H12 | `GET /api/docs/:id/revisions/:n` | `checkId`, `checkRevisionNumber` | load -> `Document.load`; then `revisions.get(id, n)`; missing -> 404 "Revision not found" (an `AppError` thrown in the handler) | `assertCan('history')` | - | - | - | summary + `content` |
| H13 | `POST /api/docs/:id/revisions/:n/restore` | `checkId`, `checkRevisionNumber`, `checkVersion` | load -> `Document.load`; `assertCan('restore')` **before** `revisions.get` (4a finding 7); missing -> 404 | `restore(user, new Revision(row), version, now)` -> 1-2 rows | `documents.saveContent` (same CTE as H4) | lost write: `afterLostWrite` (no conflict count); success: `broadcastToDoc(id, 'saved', { ..., restored: true })` after the write | `DocumentRestored { restoredFrom, revisionNumbers, version }` | `toDoc(saved)` |

Helpers inside `docs.js` that are orchestration, not HTTP: `loadDocument` (load + 404 + `Document.load`), `afterLostWrite` (reload + re-ask the domain + 409), `toDoc` and `revisionSummary` (domain/row -> response shape). Input-format checks: `checkId`, `checkRevisionNumber`, `checkUserId`, `checkVersion`, the `content` and `email` checks.

### 2.2 Real-time handlers (`src/web/realtime/handlers.js`; called by the Socket.IO adapter, not by Express)

| # | Handler | In | Load | Domain | Write | Effects | Out |
|---|---|---|---|---|---|---|---|
| S1 | `authenticate(request)` (handshake) | cookie token, same Origin | `sessions.findLive(tokenHash)` | none | - | - | `{ ok, userId, tokenHash }` or `unauthorized` / `unavailable` |
| S2 | `onJoin(connection, { docId })` | uuid | `sessions.findLive`, `documents.load` -> `Document.load` | `canRead`, `canEdit` | - | invariant -> log `kind="invariant"` | `{ ok: true, canEdit }` (the gateway acks `{ ok: true }` and stores `canEdit`) or `not_found` / `unavailable` |
| S3 | `onEdit(connection, msg)` | shape of `base`, `from`, `to`, `text` | none (by design: works in a DB outage, P2-D3c) | none (uses the `canEdit` stored at join) | - | - | the relay payload or `null` |
| S4 | `sweep(gateway)` + `sweepAccess` (timer, every 60 s) | - | `sessions.liveTokenHashes`, `documents.levelsFor` | `AccessLevel.allows(level, 'edit')` (the rights table, no aggregate) | - | `gateway.disconnectLocal(ids)` | - |

### 2.3 Auth and ops routes (`src/web/http/routes/auth.js`, `ops.js`)

| # | Route | Touches the domain? | What it orchestrates |
|---|---|---|---|
| A1 | `GET /api/auth/login` | no | provider check, state cookie, redirect URL from `identity` |
| A2 | `GET /api/auth/callback` | no | state check, `storage.ping`, `identity.exchangeCode`, email rule, `users.findByWorkosId` / `createIfAbsent` (mapping), `sessionStore.deleteExpiredForUser`, `sessions.startSession`, login metric locals, redirects |
| A3 | `POST /api/auth/logout` | no | clear cookie, `realtime.disconnectSession`, `sessionStore.deleteByTokenHash`, `identity.logoutUrl` |
| A4 | `GET /api/auth/me` | no | `users.findById` -> `{ id, email }` |
| O1 | `GET /healthz` | no | `storage.ping` with a 1 s timeout, own 503 body (outside the error mapper) |
| O2 | `GET /metrics` | no | `stats.snapshot()` -> JSON |
| O3 | `GET /metrics/prometheus` | no | `metrics.render()` |

### 2.4 Domain methods and events (`src/domain/document.js`, `events.js`)
Methods called from handlers: `Document.create`, `Document.load`, `toRecord`, `levelOf`, `can` / `canRead` / `canEdit`, `assertCan`, `save`, `restore`, `share`, `unshare`, `leave`, `delete`; `new Revision(row)`; `AccessLevel.allows`. Never called: `pullEvents`, `canShare`, `canRestore`, `canDelete`.

Seven events (ids only, no text): `DocumentCreated`, `DocumentSaved { version, revisionNumber }`, `DocumentRestored { restoredFrom, revisionNumbers, version }`, `CollaboratorAdded { userId, level }`, `CollaboratorLevelChanged { userId, from, to }`, `CollaboratorRemoved { userId, removedBy }`, `DocumentDeleted`.

### 2.5 Facts that the decisions will need
- **Side effects today vs events:** `saved` broadcast (H4, H13) <- `DocumentSaved` / `DocumentRestored`; `disconnectFromDoc` (H5, H8, H9, H10) <- `DocumentDeleted`, `CollaboratorLevelChanged`, `CollaboratorRemoved`. `DocumentCreated` and `CollaboratorAdded` drive nothing today.
- **Effects not backed by any event:** the `saveConflict` metric (a 409 is a thrown `stale_version`, not an event); `afterLostWrite`'s 409 path; H9 disconnects even when nothing was removed (no event in that case).
- **The `saved` payload needs `hash = sha256(content)`**; the events carry no text (P4-D6), so whoever builds `saved` needs the stored content (the write's result) or a hash added somewhere.
- **Order today:** every real-time effect runs after the write returned (after COMMIT for `changeAccess`; after the single CTE statement for `saveContent`), not awaited. So no effect fires for a failed write today; there is no outbox, so an effect lost after a successful commit (process crash, Redis down) is not retried. The sweep (S4) bounds a missed disconnect to one interval; a missed `saved` is not repaired.
- **Transaction boundaries today live in the adapter:** `saveContent` (one statement, content + revisions: the P4-D5 5a exception) and `changeAccess` (BEGIN / `FOR UPDATE` / decide / COMMIT, decide is synchronous). The handlers do not open transactions.
- **Events pushed inside `changeAccess`'s `decide`** live on an aggregate local to the callback; today they are lost with it.

## 3. D1: three perspectives on the audit table
Each perspective got only section 2 and derived its own use-case list: strict DDD, smallest diff, testability. Their claims about the code were checked afterwards (3.3).

### 3.1 Where all three agree
- **Same 15 use cases, one per client-callable operation:** H1-H13 (one per route) + S2 (join) + S4 (access sweep). Names differ slightly; the boundaries are the same.
- **Classification test:** "does the operation ask the domain (the Document aggregate or the `AccessLevel` rights table) to decide anything?" Yes -> use case; no -> infrastructure service.
- A1-A4 and O1-O3 -> infrastructure; S1 (handshake) -> infrastructure; **S3 (edit relay) is not a use case**: no load, no domain, it must work during a database outage (P2-D3c).
- Reads (H1, H6, H7, H11, H12) are still use cases: FR2 forbids repository access in handlers, and H6/H7/H11/H12 carry an `assertCan`.
- Granularity: secondary reads (`listAccess`, `revisions.get`, `findByEmail`, the reload in `afterLostWrite`) are steps inside a use case, never use cases.
- Input-format checks (`checkId`, `checkVersion`, `checkRevisionNumber`, `checkUserId`, content, email) stay in the web layer; the mappers (`toDoc`, `revisionSummary`) move into the application layer unchanged.
- `afterLostWrite` becomes a private step shared by save and restore (restore still does not count conflicts).
- The `saveConflict` metric is not a domain event: a typed conflict error carries `{ shared }` (where it becomes `res.locals` is a D3 item, 3.2 row 3).
- `assertCan('restore')` stays before `revisions.get` (4a finding 7).
- The `saved` hash is computed from the saved row after the write, outside the events; the events stay text-free (P4-D6).
- Effects run after the write returns, not awaited (today's order); events are pulled only after `changeAccess` / `saveContent` resolved.

### 3.2 Where they disagree
| # | Point | Strict DDD | Smallest diff | Testability | Resolved by |
|---|---|---|---|---|---|
| 1 | Events pushed inside `changeAccess`'s `decide` (H8-H10) | change the port: `changeAccess` returns the aggregate | no port change: the use case's closure keeps the aggregate in an outer variable | same as smallest diff | fact 3.3 (a) |
| 2 | H9 always disconnects, even with no removal | behaviour change: drop it | no change: an accepted leave always removes | behaviour change: drop it | fact 3.3 (b) |
| 3 | Who turns the conflict error into `res.locals.saveConflict` | the web layer | the H4 handler (about 3 lines) | the error mapper | D3 |
| 4 | Infra services | `AuthService` for A1-A4, `HealthService` / `MetricsService` for O1-O3 | service for A2-A4 only; A1, O1-O3 already make one infrastructure call and stay | auth service A1-A4, ops service O1-O3 | D1 (AC1 wording) |
| 5 | Session check inside join (S2) | a `SessionVerifier` port inside the use case | the use case takes `tokenHash` and does the lookup | the use case takes `tokenHash` | D1 (minor) |
| 6 | How effects are triggered | in-process handlers after save | a `dispatch(events, saved)` function in the application layer | a publisher port; use cases never see the real-time port | D4 |
| 7 | Packaging | one class per use case + named ports (`Clock`, `IdGenerator`, ...) | 2 new files (`src/application/documents.js`, an auth service) | plain functions with injected ports | D5 |
| 8 | S4 input | the live connections | nothing (the use case asks the gateway) | the live connections | D1 (minor) |

### 3.3 Facts checked in the code
- **(a)** `changeAccess` calls `decide` exactly once and synchronously in both implementations (`src/infrastructure/adapters/postgres.js:156`, `tests/fakes/memory-storage.js:147`); an error from `decide` rolls back and passes through. So capturing the aggregate in the closure and calling `pullEvents()` after `changeAccess` resolves works with no port change, and no event is pulled for a rolled-back change.
- **(b)** `leave()` throws `not_member` for a non-member and `owner_cannot_leave` for the owner (`src/domain/document.js:281-291`); every other caller holds a grant, and under `FOR UPDATE` `#remove` then always returns true and pushes `CollaboratorRemoved`. So "H9 always disconnects" today equals "disconnect on `CollaboratorRemoved`": driving it from the event is not a behaviour change. Strict DDD and testability did not open the domain code and were wrong on this point.

## 4. D1 proposal

### 4.1 Rule, granularity, classification test
- **Use case rule:** a use case is one operation started by a client (a route or socket message) or by the system (the sweep timer) whose outcome depends on a domain decision. It takes a plain input and runs load -> domain -> save -> pull events, then returns a plain output (a DTO or nothing). It never takes or returns a web-framework or domain object (FR1, FR3, NFR1).
- **Granularity:** one use case per operation, so one per route or socket message, plus the sweep. Secondary reads (`listAccess`, `revisions.get`, `findByEmail`), the reload after a lost write, the mappers and the events-to-effects step are steps inside a use case, never use cases of their own.
- **Classification test:** does the operation ask the domain (the `Document` aggregate or the `AccessLevel` rights table) to decide anything? Yes -> use case. No -> infrastructure service. Input-format checks are not a decision; they stay in the web layer (3.1).

### 4.2 The 15 use cases
| # | Use case | Covers | Input | Output | Events pulled |
|---|---|---|---|---|---|
| U1 | ListDocuments | H1 | userId | `[{ id, title, updatedAt }]` | - |
| U2 | CreateDocument | H2 | userId, title | document DTO | DocumentCreated |
| U3 | GetDocument | H3 | userId, docId | document DTO | - |
| U4 | SaveDocument | H4 | userId, docId, content, version | document DTO; conflict error with `{ shared }` | DocumentSaved |
| U5 | DeleteDocument | H5 | userId, docId | nothing | DocumentDeleted |
| U6 | GetMyAccess | H6 | userId, docId | `{ level }` | - |
| U7 | ListAccess | H7 | userId, docId | `[{ userId, email, level, grantedAt }]` | - |
| U8 | ShareDocument | H8 | userId, docId, email, level | `{ userId, email, level, grantedAt }` | CollaboratorAdded / CollaboratorLevelChanged / none |
| U9 | LeaveDocument | H9 | userId, docId | nothing | CollaboratorRemoved (self) |
| U10 | RemoveCollaborator | H10 | userId, docId, targetUserId | nothing | CollaboratorRemoved (owner) / none |
| U11 | ListRevisions | H11 | userId, docId | `[{ number, kind, restoredFrom, docVersion, createdAt, byMe }]` | - |
| U12 | GetRevision | H12 | userId, docId, n | summary + `content` | - |
| U13 | RestoreRevision | H13 | userId, docId, n, version | document DTO | DocumentRestored |
| U14 | JoinDocument | S2 | tokenHash, docId | `{ canEdit }` (internal: the gateway stores it; the socket join ack stays exactly `{ ok: true }`), or `not_found` / `unavailable` | - |
| U15 | CheckLiveAccess | S4 (access part) | see 4.4 | see 4.4 | - |

### 4.3 Open question (a): A1 and O1-O3
Options:
- (a1) one service per group for all seven (AuthService A1-A4, OpsService O1-O3);
- (a2) services only where a route orchestrates (A2, A3, A4);
- (a3) AuthService for the whole flow A1-A4; O1-O3 unchanged. **Recommended.**

### 4.4 Open question (b): what S4 takes as input
Options:
- (b1) plain connections in, ids out;
- (b2) the real-time port injected, the use case does it all;
- (b3) (docId, userId) pairs in, stale pairs out.

**Recommended: (b2).**

### 4.5 D1 approved 2026-11-22 with (a3) and (b2); draft record fields (final after the explain-back)
- **Considered:** coarse (one service per aggregate); fine-grained (one per domain method, breaks AC1); per operation (chosen). (a): a1, a2, a3 (chosen). (b): b1, b2 (chosen), b3.
- **Tradeoff:** 15 small units and more wiring in `server.js` instead of one handler file. U1 and U6 are use cases although they make no domain change, because FR2 forbids repository access in handlers (and U6 carries an `assertCan`). The ops routes O1-O3 are a documented exception: they call one infrastructure object directly. The edit relay (S3) is not a use case. CheckLiveAccess depends on per-replica connection state.
- **Revisit when:** a route needs two use cases; a second entry point (CLI, queue consumer) does not fit the per-operation input; an ops route gains orchestration beyond one call; the edit relay needs a stored-state check (would change the P2-D3c outage behaviour); the sweep moves out of the replicas.

## 5. D2 proposal: DTO design

### 5.1 Facts: what pins each frozen shape today
| Shape | Produced today by | Exact keys pinned by | Guard on that test |
|---|---|---|---|
| Document `{ id, title, content, version, createdAt, updatedAt }` | `toDoc` (H2, H3, H4, H13) | `tests/api/crud.test.js:24`; `tests/unit/handlers-docs.test.js:26`; restore: `tests/api/revisions.test.js:52` | Phase 1-2 freeze (`296990d`, no exceptions); Phase 3 freeze (allow-listed); Phase 4 (not frozen yet, P5-D6) |
| List item `{ id, title, updatedAt }` | inline map in H1 | `crud.test.js:54`; `handlers-docs.test.js:35` | Phase 1-2 freeze; Phase 3 freeze |
| My access `{ level }` | inline in H6 | `tests/api/sharing-rights.test.js:51,109`; `ui-phase4.test.js:157` (exact object) | Phase 4 |
| Access entry `{ userId, email, level, grantedAt }` (GET list) | inline map in H7 | `sharing-rights.test.js:54` | Phase 4 |
| Access entry (PUT answer) | inline in H8 | **status only** (`sharing-rights.test.js:73-74`); keys not pinned | - |
| Revision summary `{ number, kind, restoredFrom, docVersion, createdAt, byMe }` | `revisionSummary` | `revisions.test.js:35` (exact object) | Phase 4 |
| Revision detail (summary + `content`) | H12 | **`content` only** (`revisions.test.js:38,60`); keys not pinned | - |
| Socket join ack `{ ok: true }`, `saved` payload | gateway, H4, H13 | frozen real-time tests | Phase 1-2 / Phase 3 |
- All key checks sort the keys, so **key order is not pinned** anywhere; byte-identical JSON also depends on key order.
- `GET /api/docs` comes from `listForUser` (`SELECT id, title, updated_at ... WHERE owner_id = $1 OR id IN (... document_access ...)`): no level today.

### 5.2 Options
- **Option A:** plain input objects, free mapper functions, purpose-specific shapes. **Recommended.**
- **Option B:** request and response DTO classes.
- **Option C:** one shape per resource.
- **Option D:** a `level` field on `GET /api/docs`. A contract change, decided separately.

### 5.3 Proof plan
- golden byte tests per mapper;
- new key pins for the PUT access answer and the revision detail;
- an NFR2 extra-field test;
- an AC2 plain-output check in the use-case unit tests;
- the existing frozen key tests.

## 6. D3 proposal: error mapping

### 6.1 Facts
- Today `src/infrastructure/errors.js` holds `AppError(status, body)` and subclasses `ValidationError` 400, `UnauthenticatedError` 401, `NotFoundError` 404 "Document not found", `ConflictError` 409 `{ error, currentVersion }`, `StorageUnavailableError` 503. Each carries its HTTP status and body: the status is chosen where the error is thrown.
- `src/domain/errors.js`: `DomainError(code, message, details)`, 13 codes, no status; the error mapper's table maps codes to HTTP.
- Thrown in handlers today and moving into use cases: `NotFoundError` (missing doc, lost delete race, `changeAccess` null), `AppError(404, 'Revision not found')`, `ConflictError` (lost write).
- `res.locals.saveConflict` is read by `access-log.js:78`, which passes it to `prometheus.js` `recordHttp` (`doc_save_conflicts_total{shared}`). It is set only for PUT (H4), on both stale paths (the domain's `stale_version` and a lost write); restore does not count.
- Clients read the `error` field: `public/index.html:70`, `share.html:60`, `history.html:54`. nginx answers 429 `{ "error": "Too many requests" }` itself (`tests/stack/auth.test.js:134`).
- Lines with an exact `{ error: '...' }` HTTP-body assertion (grep, socket acks excluded):
  - Phase 1-2 freeze (`296990d`, no exceptions, P3-C): `tests/api/crud.test.js` 5, `concurrency.test.js` 5, `auth.test.js` 2, `ownership.test.js` 1, `auth-required.test.js` 1, `ui-realtime.test.js` 1 (a mocked 503 the page reads), `tests/stack/auth.test.js` 3, `tests/stack/health.test.js` 1;
  - Phase 3 freeze (`d651e63`, allow-list): `tests/unit/middleware.test.js` 20, `handlers-docs.test.js` 13, `handlers-auth.test.js` 2;
  - Phase 4 (not frozen yet): `sharing-rights.test.js` 13, `revisions.test.js` 2, `handlers-phase4.test.js` 3, `co-edit-two-users.test.js` 1, `sharing-phase4.test.js` 1.
- The status order is proven end to end by `tests/api/sharing-rights.test.js` (rights table x every route: 400 -> 404 -> 403 -> 400 -> 409) plus the Phase 2 tests for 401 -> 503 -> 401 (`auth-required.test.js`, `tests/stack/auth.test.js`) and `tests/stack/health.test.js` (503).

### 6.2 Options (detail in the chat presentation)
A reuse the HTTP-carrying `AppError` types in use cases; **B an `ApplicationError(code, message, details)` type with no status, one code table in the error mapper (recommended)**; C new codes in `DomainError`; D the `{ code, message, requestId }` envelope (separate, breaks the tests above). Conflict metric: M1 the error carries `shared`, the error mapper sets `res.locals.saveConflict` (recommended); M2 the handler copies it; M3 the use case calls a metrics port.

## 7. D4 proposal: side-effect coordination

### 7.1 Facts
- Restore pushes only `DocumentRestored` (not also `DocumentSaved`): `src/domain/document.js` `save` and `restore` each push one event after `#apply`.
- Events are pushed on the in-memory aggregate **before** the write (`save`, `restore`, `share`, `unshare`, `leave`, `delete`, `create`); so "pull only after the write resolved" is what prevents phantoms.
- Writes and their commit: `documents.create` (one INSERT), `saveContent` (one CTE statement: content + 0-2 revisions, P4-D5 5a), `delete` (one DELETE, cascades), `changeAccess` (BEGIN, `FOR UPDATE`, synchronous `decide`, write, COMMIT; ROLLBACK if `decide` throws). Each resolves only after its commit.
- Today every effect runs after the write resolved, not awaited; no outbox; a crash between commit and effect loses the effect. Repairs that exist: a missed `saved` -> the client resyncs on its next mismatched delta (R2) or reload; a missed disconnect -> the access sweep (U15) within one interval (60 s; 2 s on the test stack).
- Metrics on the write path: only `doc_save_conflicts_total` (from an error, P5-D3 M1). No metric is driven by an event today.

### 7.2 Options (detail in the chat presentation)
Coordination: C1 direct calls after commit; **C2 an in-process dispatcher function injected into use cases (recommended)**; C3 a publisher port with an adapter. Hash: **h1 computed by the `saved` effect handler from the write result (recommended)**; h2 a port method that hashes in the adapter; h3 a hash in the event. Outbox: **not now (recommended)**. P4-D5 5a: **keep; the port call is the transaction boundary (recommended)**; unit-of-work port; revision insert by an event handler.

## 8. D5 proposal: `src/application/` and the import rule

### 8.1 Facts
- Current runtime imports across layers: `src/web/http/middleware/error-mapper.js` -> `src/domain/errors`; `src/web/http/routes/docs.js` -> `src/domain/document`, `src/domain/revision`; `src/web/realtime/handlers.js` -> `src/domain/document`, `access-level`, `errors`; web -> `src/infrastructure/errors` (5 files); `src/infrastructure/adapters/postgres.js` -> `../errors`; `server.js` -> `src/web/app`, `src/web/realtime/handlers`, `src/infrastructure/log`, the five adapters (it is the only importer of adapters).
- The three import-rule tests: `tests/unit/architecture.test.js` (Phase 3, frozen against `d651e63`, allow-listed "path-only" in `phase3-tests-unchanged.test.js`; 4 tests), `tests/unit/domain-boundary.test.js` (4a; 4 tests (1)-(4)), `tests/unit/layer-rules.test.js` (SRC-D1; 1 test). 9 tests in all.
- The Phase 3 guard runs `git diff --diff-filter=DMRT ... -- tests` excluding every allow-listed file, and checks that each allow-listed file existed at `d651e63`. So deleting an allow-listed file passes the guard; only its reason text needs updating. `domain-boundary.test.js` and `layer-rules.test.js` were added after `d651e63` and are not frozen yet (P5-D6 freezes the Phase 4 files after this decision).
- Callers of `createApp` / `createRealtimeHandlers` in tests: only `tests/fakes/test-app.js` (used by every unit handler test) and `tests/unit/public-collision.test.js`; both Phase 3 files, both already allow-listed (path-only).

### 8.2 Options (detail in the chat presentation)
Layout: L1 one file per use case; **L2 one file per resource, flat (recommended)**; L3 one file. Web -> domain: N3a web imports nothing from `src/domain/` (application re-exports `DomainError`); **N3b web may import `src/domain/errors.js` only (recommended)**. Wiring: **W1 `server.js` builds the application and passes it in `createApp(deps)` (recommended)**; W2 `createApp` builds the application from the ports. Merge: one file `tests/unit/layers.test.js`; the three old files deleted.

## 9. D6 and D7 proposals

### 9.1 D6: freezing the Phase 4 test files
- Facts: `tests/unit/phase3-tests-unchanged.test.js` (4a, not frozen) guards every file in `tests/` that existed at `d651e63`, excluding its allow-list entirely; it also checks the `package.json` scripts and that no test skips, marks todo or runs only some tests. `tests/unit/prior-tests-unchanged.test.js` (Phase 3, frozen) guards the Phase 1-2 folders against `296990d` with no exceptions (P3-C). `tests/test-counts.json` (4a) changes whenever a floor rises.
- **A (recommended): freeze now at `91fe0fd`.** A new `tests/unit/phase4-tests-unchanged.test.js` replaces `phase3-tests-unchanged.test.js`. It requires every file in `tests/` at `91fe0fd` to be byte-identical, which re-freezes the Phase 3 allow-listed files in their `91fe0fd` state, so the Phase 3 allow-list disappears with its file. It keeps the scripts check and the skip/todo/only check, now against `91fe0fd`. Its allow-list says the kind of change allowed:
  - **deleted** (the file must be absent): `architecture.test.js`, `domain-boundary.test.js`, `layer-rules.test.js`, `phase3-tests-unchanged.test.js`;
  - **modified**: `tests/fakes/test-app.js`, `tests/unit/public-collision.test.js` (P5-D5 W1);
  - **floors**: `tests/test-counts.json`, where each floor may only rise against `91fe0fd`.

  So only the two "modified" files are unguarded during Phase 5, and nothing else. The Phase 1-2 guard is left as it is: it is frozen, with no exceptions, and merging it would itself be an exception.
- **B: freeze at the end of Phase 5** (the last Phase 5 commit that changes a prior test file; the guard is written in the last sub-phase). The allow-list is empty when frozen and nothing carries into Phase 6. But the Phase 4 tests are unguarded exactly while the handlers are rewritten (AC6 risk), and the Phase 3 allow-list keeps growing during Phase 5.

### 9.2 D7: the P3-A revisit
- Last full run (DEL-1, 2026-11-22): unit 0.7 s, docs 0.1 s, api 71.7 s, load 348.9 s, stack 989.5 s, about 1411 s (23.5 min). Stack plus load are 95% of it.
- Phase 5 adds mostly unit tests (well under 1 s) and a few api tests; it adds no stack test, apart from what the as-built checks may need.
- **A (recommended): keep, with a new trigger:**
  - a full run past 30 min;
  - the stack group past 20 min;
  - or the start of Phase 6, whichever comes first.
- **B: shorten now.** Run the stack files in parallel test projects (memory and CPU on one machine; flaky timing in the failover and monitoring tests), or cut the 61 s AC5 wait by injecting the P4-D4 floor (changes a Phase 4 test and the domain constant). Either touches tests that Phase 5 is meant to keep unchanged.

## 10. Phase 5 target diagram
The as-built cumulative diagram from the top of `architecture-decisions.md`, with Phase 5 drawn on top of it. Rendered with Mermaid 10.9.1 (40 nodes, 52 edges, 11 subgraphs; no errors).
Phase 5 legend:
- **new** (`p5`: white fill, thick black border): the application layer (use cases, mappers, dispatcher, `ApplicationError`) and AuthService;
- **changed** (`p3c5` / `p4c5`: original fill, thick black dashed border): `server.js` (`createApplication`, U15 on the timer), the error mapper (one table, `saveConflict`), the route handlers (parse, call, return), the real-time handlers (join through U14, mapped acks), and the domain events (now pulled).
- Edges removed: routes and real-time handlers -> domain; routes -> repositories, gateway and identity provider. Edges added: routes -> use cases and AuthService; use cases -> domain, repositories, mappers and dispatcher; dispatcher -> gateway; AuthService -> identity provider and repositories.

```mermaid
flowchart TB
  user([User])
  operator([Operator])

  subgraph PRES["Presentation layer: browser"]
    login["login.html<br/>Sign in or create an account<br/>Continue with Google"]
    idx["index.html<br/>documents list (own + shared, from the API)<br/>create, log out"]
    doc["doc.html<br/>editor, 1 s autosave, rules R1-R6<br/>+ R6b re-read on restored: true<br/>+ R7 403 / R8 404 banners, text kept<br/>+ R9 Viewer read-only via access/me"]
    share["share.html<br/>owner: access list, grant,<br/>change level, remove"]
    hist["history.html<br/>Owner, Editor: revisions,<br/>view, restore (version seen)"]
    css["app.css<br/>design tokens, shared components<br/>linked by every page<br/>(rules: design-standards.md)"]
  end

  subgraph EXT["External identity (SaaS, HTTPS)"]
    workos["WorkOS AuthKit<br/>hosted sign-in page, users"]
    google["Google OAuth"]
  end

  subgraph EDGE["Edge layer: Docker Compose, one host"]
    nginx["nginx 1.27<br/>reverse proxy, passive failover, WebSocket<br/>rate limits: login, callback<br/>+ PUT /api/docs/*/access: 10/min per session (429)"]
  end

  subgraph APP["Application: app1 + app2 (same image, Node 22, stateless)"]
    root["server.js: composition root<br/>builds adapters, createApplication,<br/>AuthService, createApp(deps)<br/>60 s sweep timer: session sweep + U15"]
    subgraph WEB["Web layer: src/web (app.js, http, realtime)"]
      mw["Middleware pipeline 1-6<br/>6 error mapper: one table, DomainError<br/>+ ApplicationError codes to HTTP<br/>(bodies byte-identical); sets saveConflict"]
      routes["Route handlers: parse, call one use case<br/>(or AuthService), return the DTO<br/>input-format checks only"]
      rth["Real-time handlers<br/>join calls U14, maps errors to acks<br/>edit relay (no load), Viewer edits dropped<br/>session sweep"]
    end
    subgraph APL["Application layer: src/application (no web, no infrastructure, node:crypto only)"]
      uc["Use cases U1-U15<br/>documents, sharing, revisions, realtime<br/>plain input; load, ask the domain,<br/>save, pull events after commit"]
      map["mappers.js<br/>6 response DTOs"]
      disp["dispatcher.js<br/>event to effect: saved broadcast,<br/>disconnectFromDoc; effect errors logged"]
      aerr["errors.js<br/>ApplicationError: not_found,<br/>revision_not_found, conflict"]
    end
    subgraph DOM["Domain layer: src/domain (no imports outside, no globals)"]
      dagg["Document aggregate (root)<br/>title, content, version, owner,<br/>grants (max 50), revision summary<br/>can(), save, share, unshare, leave,<br/>restore, delete, toRecord"]
      ragg["Revision aggregate<br/>append-only, (document, number)"]
      dvo["Title, AccessLevel (value objects)<br/>7 domain events (pulled by use cases<br/>after commit)<br/>DomainError (13 codes)"]
    end
    subgraph PORTS["Abstraction layer: src/infrastructure/ports (plain data)"]
      repo["Document / Revision / Session / User<br/>repositories: load, saveContent,<br/>changeAccess, listForUser, levelsFor, ..."]
      gw["RealtimeGateway<br/>+ disconnectFromDoc"]
      idp["IdentityProvider"]
    end
    authsvc["src/infrastructure/auth-service.js<br/>AuthService: login state, callback,<br/>logout, me (no domain)"]
    subgraph ADP["Adapters: src/infrastructure/adapters (the only library imports)"]
      pga["postgres.js<br/>pg Pool, max 20 per replica<br/>one-statement save (CTE)<br/>grant changes: FOR UPDATE"]
      sio["socketio.js<br/>rooms per document, document + user,<br/>and session; lower-case document ids"]
      rfo["redis-fanout.js<br/>soft dependency"]
      wos["workos.js"]
      pma["prometheus.js<br/>+ doc_save_conflicts_total{shared}<br/>+ db_pool_waiting"]
    end
  end

  subgraph DATA["Data layer"]
    pg[("PostgreSQL 16<br/>documents + title CHECK, summary columns<br/>+ document_access, + revisions<br/>users, sessions")]
    redis[("Redis 7<br/>pub/sub only")]
  end

  subgraph OPS["Operations"]
    schema["schema (one-shot)<br/>migrations 001-005<br/>005: title pre-check, backfill"]
    backup["backup<br/>hourly pg_dump, 24 hourly + 7 daily"]
    wipe["wipe-data.sh<br/>+ document_access, revisions"]
    dumps[/"BACKUP_DIR"/]
    prom["Prometheus + alerts"]
    am["Alertmanager"]
    graf["Grafana"]
  end

  user --> login
  user --> idx
  user --> doc
  user --> share
  user --> hist
  user -- "HTTPS: hosted sign-in" --> workos
  workos -- "OAuth 2.0" --> google
  login -- "HTTP: /api/auth/*" --> nginx
  idx -- "HTTP + cookie: /api/docs" --> nginx
  doc -- "HTTP + cookie: /api/docs/:id, access/me<br/>WebSocket: join, edit, saved (+ restored)" --> nginx
  share -- "HTTP + cookie: /api/docs/:id/access" --> nginx
  hist -- "HTTP + cookie: /revisions, /restore" --> nginx
  nginx -- "HTTP, load-balanced" --> mw
  nginx -- "WebSocket, load-balanced" --> sio
  root -- "createApp(deps)" --> mw
  mw --> routes
  mw -- "maps DomainError codes" --> dvo
  mw -- "maps ApplicationError codes" --> aerr
  routes -- "one call, plain input" --> uc
  routes -- "auth routes" --> authsvc
  rth -- "join: U14" --> uc
  root -- "timer: U15" --> uc
  uc -- "load, ask, pull events" --> dagg
  uc -- "plain data" --> repo
  uc --> map
  uc -- "events + write result" --> disp
  disp -- "saved, disconnectFromDoc" --> gw
  uc -- "U15: localConnections, disconnectLocal" --> gw
  authsvc --> idp
  authsvc -- "users, sessions" --> repo
  dagg -- "creates" --> ragg
  dagg --> dvo
  sio -- "events" --> rth
  rth -- "plain data" --> repo
  repo -. "implemented by" .-> pga
  gw -. "implemented by" .-> sio
  idp -. "implemented by" .-> wos
  sio -- "Socket.IO adapter: rooms, disconnects" --> rfo
  mw -- "metrics" --> pma
  pga -- "SQL" --> pg
  rfo -- "pub/sub" --> redis
  wos -- "HTTPS API" --> workos
  schema -- "SQL DDL at start" --> pg
  backup -- "pg_dump" --> pg
  backup --> dumps
  wipe -- "pg_dump, then TRUNCATE" --> pg
  wipe --> dumps
  operator -- "runs once" --> wipe
  prom -- "scrape /metrics/prometheus" --> mw
  prom --> am
  graf -- "PromQL" --> prom
  operator -- "127.0.0.1 only" --> graf

  classDef p0 fill:#e8f0fe,stroke:#4a6fa5,color:#000
  classDef p1 fill:#e6f4ea,stroke:#3b7d4f,color:#000
  classDef p2 fill:#fde8d7,stroke:#c0612b,color:#000
  classDef p2e fill:#efe4fb,stroke:#6b3fa0,color:#000
  classDef p3 fill:#d9f2ef,stroke:#00796b,stroke-width:2px,color:#000
  classDef p4 fill:#fde2e2,stroke:#b3261e,stroke-width:3px,color:#000
  classDef p0c fill:#e8f0fe,stroke:#b3261e,stroke-width:3px,stroke-dasharray:6 4,color:#000
  classDef p1c fill:#e6f4ea,stroke:#b3261e,stroke-width:3px,stroke-dasharray:6 4,color:#000
  classDef p2ec fill:#efe4fb,stroke:#b3261e,stroke-width:3px,stroke-dasharray:6 4,color:#000
  classDef p3c fill:#d9f2ef,stroke:#b3261e,stroke-width:3px,stroke-dasharray:6 4,color:#000
  classDef p5 fill:#ffffff,stroke:#000000,stroke-width:4px,color:#000
  classDef p3c5 fill:#d9f2ef,stroke:#000000,stroke-width:4px,stroke-dasharray:3 3,color:#000
  classDef p4c5 fill:#fde2e2,stroke:#000000,stroke-width:4px,stroke-dasharray:3 3,color:#000
  classDef ui fill:#fff5d6,stroke:#a36a00,stroke-width:3px,color:#000
  class idx p0
  class login,redis,prom,am,graf,operator p2
  class workos,google p2e
  class backup,dumps p1
  class wos,idp,rfo p3
  class css ui
  class share,hist,dagg,ragg p4
  class doc p0c
  class nginx,pg,schema p1c
  class wipe p2ec
  class repo,gw,pga,sio,pma p3c
  class uc,map,disp,aerr,authsvc p5
  class root,mw,routes,rth p3c5
  class dvo p4c5
```


## 11. Sub-phases and test plan

### 11.1 Sub-phases (each ends with a review by a fresh reviewer, the full `DEPLOY_SOURCE=worktree npm test` with per-group times, a report, and a commit only when the architect says so)
| | Scope | Running code changed? |
|---|---|---|
| **5a** | Guards and characterization: D6 guard `phase4-tests-unchanged.test.js` at `91fe0fd` (replaces the Phase 3 guard); the merged `tests/unit/layers.test.js` (old 9 checks + 3 new rules, self-check aware that `src/application/` is still empty); golden `JSON.stringify` tests for the six shapes and the two new key pins, **seen passing against the Phase 4 code** (P5-D2); D7 recorded | no |
| **5b** | The application core, not wired yet: `src/application/` (errors, mappers, dispatcher, `documents.js`, `sharing.js`, `revisions.js`) with use-case unit tests (in-memory repositories, in-memory real-time); the phantom tests, AC2 plain-output check, NFR2 mapper test, AC5 dispatcher tests | no (new files only) |
| **5c** | HTTP wiring: `createApplication`, W1 in `server.js`, `test-app.js`, `public-collision.test.js`; thin doc routes; the error mapper's application table and `saveConflict` (M1); AuthService and thin auth routes; the effect-error test; the AC1 route-shape test; the AC4 table test | yes |
| **5d** | Real time: `realtime.js` (U14, U15), thin `src/web/realtime/handlers.js` with the socket mapping, the timer calls the session sweep then U15; the socket mapping test; the layers self-check now requires `src/application/` files | yes |
| **5e** | Verification and documents: final full run; paired write p95 (A = `91fe0fd`, B = the Phase 5 code; 3 + 3 alternating; 100 and 400 writes/s); floors raised; as-built diagram for approval; then `phase5-summary.md` | no |

### 11.2 Acceptance criteria -> tests
| AC | Test (new unless marked) |
|---|---|
| AC1 handler shape | `layers.test.js` web and composition rules; an AC1 route-shape test: the app is built with spy use cases, one request per route, exactly one call, its output returned unchanged; existing api tests unchanged |
| AC2 no domain object returned | the plain-output check in every use-case unit test; the golden tests; the web rule (from the domain only `errors.js`) |
| AC3 no web-framework import in use cases | `layers.test.js` application rule |
| AC4 consistent error mapping | the mapper table test; the socket mapping test; `tests/api/sharing-rights.test.js` unchanged |
| AC5 events consumed | dispatcher drops events -> no effects; one test per map entry; phantom tests (null, throw, `decide` throws); effect-error test (200 and a log line); `tests/api/realtime.test.js`, `revisions.test.js`, `tests/stack/access-live-phase4.test.js` unchanged |
| AC6 prior tests pass | the full `npm test`; the Phase 1-2 guard; the new Phase 4 guard; count floors; the characterization tests written in 5a |
| NFR3 use cases unit-testable | the use-case suite runs in the unit group, with no infrastructure |

### 11.3 Mutation checks planned
The 12 of P5-D5; pull before the write (phantoms); remove the dispatcher catch (effect error); a mapper that spreads its input (NFR2); one mapper key reordered (golden); a code mapped to a different status (AC4 table); a route calling the repository or two use cases (AC1 shape test); U13 counting conflicts; U14 mapping `invalid_stored_state` to `unavailable`; U15 without the edit-right comparison.
