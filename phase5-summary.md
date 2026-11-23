# Phase 5 summary (input for Phase 6)

Sources of truth: `architecture-decisions.md` (every decision in the 5-field format, the Phase 5 requirements, the dated amendments, and the **approved as-built cumulative diagram** at the top of the file, approved 2026-11-23, with its list of differences from the target). Plan, handler audit and option analysis: `phase5-plan.md` (section 2 the audit of every handler, section 10 the approved target diagram, section 11 the sub-phases and the test plan). Sub-phase history and the numbers per sub-phase: `phase5-handoff.md`. Together with `architecture-decisions.md`, this file is the sole input for a fresh Phase 6 session. It keeps "proven by a test" and "assumed" apart.

## 1. Requirements (Phase 5)
In Phase 5 documents, FRn/NFRn/ACn mean Phase 5 ids; earlier ids carry their prefix (P2-, P3-, P4-).

| Id | Requirement | How it is met |
|---|---|---|
| FR1 | Every business operation goes through a use case; operations that do not touch the domain go through infrastructure services | 15 use cases U1-U15 in `src/application/` (P5-D1); AuthService in `src/infrastructure/auth-service.js` for login, callback, logout and `/api/auth/me`; the ops routes make one call to an existing infrastructure object (a documented exception) |
| FR2 | Thin route handlers: parse, call, return; no domain calls, no repository access, no manual side effects | `routes/docs.js` and `routes/auth.js` make one call each (P5-D5 W1); `createApp(deps)` gives the routes the application and AuthService only, never a repository |
| FR3 | The API never exposes domain objects; DTOs define the boundary | six mapper functions in `src/application/mappers.js`, each naming its fields (P5-D2); plain input objects per use case |
| FR4 | Errors map consistently, in one place | one HTTP table in the error mapper for every `DomainError` and `ApplicationError` code; one socket mapping in the join handler (P5-D3); bodies byte-identical to Phase 4 |
| FR5 | Domain events are consumed; effects happen because of the event | an in-process dispatcher with one map from event type to effect (P5-D4); use cases pull and dispatch only after the write resolved |
| NFR1 | Use cases import nothing from the web framework | `src/application/` imports only `src/application/`, `src/domain/` and `node:crypto` (P5-D5), checked by `layers.test.js` |
| NFR2 | A new or renamed domain field does not change the API | each mapper names its output fields; an extra-field test per mapper |
| NFR3 | Use case tests run on in-memory repositories and real-time service | the `application-*` unit tests use `tests/fakes/memory-storage.js` and `memory-realtime.js`; the whole unit group (227 tests) takes about 1 s |

| AC | Acceptance criterion | Test |
|---|---|---|
| AC1 | Every route handler: parse -> exactly one use case (or infrastructure service) -> return | `tests/unit/route-shape.test.js` (spies in place of the application and AuthService: exactly one call, the exact plain input, the output byte for byte); `layers.test.js` web and composition rules |
| AC2 | No domain object returned from any endpoint | the plain-output check in every use-case unit test; the golden tests; the web rule (from the domain only `errors.js`) |
| AC3 | Use case files have zero imports from the web framework | `layers.test.js` application rule |
| AC4 | Every domain error type maps to the same status everywhere; uniform envelope | `tests/unit/error-table.test.js` (every code, read from the two error modules); `tests/unit/socket-mapping.test.js`; `tests/api/sharing-rights.test.js` unchanged |
| AC5 | Events consumed; effects from event consumption | `application-dispatcher.test.js` (one test per event type); a dispatcher that drops events gives no effect; the phantom tests; `effect-error.test.js`; the frozen real-time and revision tests unchanged |
| AC6 | All Phase 1-4 tests pass; behaviour stable; changed prior tests updated, not skipped | the full `npm test`; the Phase 1-2 guard; the new Phase 4 guard (P5-D6); the count floors; the 5a characterization tests (golden shapes, key pins) written and seen passing before any code moved |

Quality-attribute ranking: Performance > Resilience > Scalability > Consistency > Maintainability.

## 2. What was decided (all approved by the Software Architect, 2026-11-22, amendments 2026-11-22 and 2026-11-23)
Full text in `architecture-decisions.md`, Phase 5 section.
- **P5-D1 Use case boundaries:** one use case per operation that asks the domain (U1-U15); AuthService as an infrastructure service; the ops routes stay as they are; the edit relay and the socket handshake are not use cases. **Amendments:** U14 throws and the join handler maps the error; **D2a** U15 returns `{ disconnected }` and throws on a storage error, and the timer writes the Phase 4 log lines (with two accepted consequences: the sweep's gateway must be the application's, and a `disconnectLocal` throw is now caught and logged instead of ending the process).
- **P5-D2 DTO design:** plain inputs, six free mapper functions, one shape per view, dates as ISO strings; no `level` on `GET /api/docs`; characterization first.
- **P5-D3 Error mapping:** `ApplicationError` (`not_found`, `revision_not_found`, `conflict`) with no HTTP status; one HTTP table in the error mapper; one socket mapping in the join handler; the conflict metric set by the mapper when the conflict carries `shared` (M1). **Amendment B1:** `route()` lets `ApplicationError` through.
- **P5-D4 Side-effect coordination:** an in-process dispatcher (C2), the hash from the write result (h1), no phantom events, an effect error never turns a committed write into an error answer (a deliberate behaviour change), no outbox, P4-D5 5a kept. **Amendment:** a failed effect counts in `app_errors_total` as kind `unhandled`. **Note:** an effect-error log line has no `requestId` (accepted). **Measurement:** paired write p95 0.98x / 1.01x (section 4).
- **P5-D5 `src/application/` and the import rule:** a flat folder, the import matrix, W1 wiring, one merged `layers.test.js`. **Amendments:** **A1** `createApplication` in `src/application/index.js`; **C1** AuthService creates the session row and the web layer only sets the cookie; **D1a** the handshake and the session sweep stay in the real-time handlers; the 5a ratchet of Phase 4 domain imports in `src/web/` ended empty in 5d and was removed.
- **P5-D6 Freezing the Phase 4 test files:** a guard at `91fe0fd` with an allow-list by kind (deleted, modified, floors). **Amendment:** the 5a characterization files are pinned by sha256.
- **P5-D7 P3-A revisit:** keep `npm test` as it is; new trigger: a full run past 30 min, the stack group past 20 min, or the start of Phase 6.
- **Test-run rule (architect, 2026-11-22, corrected 2026-11-23):** a full run only for a sub-phase that changes code the server runs (5c, 5d); otherwise unit and docs before the commit and the clean-checkout and clone-mode tests after it.

## 3. Architecture (as built)
The approved as-built diagram is the **"Architecture diagram (cumulative)"** at the top of `architecture-decisions.md` (Mermaid 10.9.1, 40 nodes, 54 edges, 11 subgraphs); its legend lists the layer rules and the five differences from the Phase 5 target. Nothing changed outside the app (no schema, nginx, Compose, client or metric change). Inside each replica:

| Path | Layer | What |
|---|---|---|
| `src/application/index.js` | application | `createApplication({ documents, revisions, users, sessions, realtime, now, log })` -> the 15 use cases and `dispatch`, nothing else |
| `src/application/documents.js`, `sharing.js`, `revisions.js`, `realtime.js` | application | U1-U5, U6-U10, U11-U13, U14-U15; each a factory with its own dependencies -> `async (plainInput) => dto` |
| `src/application/mappers.js`, `errors.js`, `dispatcher.js` | application | six DTO mappers; `ApplicationError`; event -> effect (`saved` broadcast, `disconnectFromDoc`), a failed effect logged and counted |
| `src/infrastructure/auth-service.js` | infrastructure | `startLogin`, `completeLogin` (state check, code exchange, user mapping, our session row), `logout`, `me` |
| `src/web/http/routes/docs.js`, `auth.js` | web | input-format checks, one call, return; cookies, redirects and `res.locals` stay in `auth.js` |
| `src/web/http/middleware/error-mapper.js` | web | `route()` passes `AppError`, `DomainError`, `ApplicationError`; one table for both code sets; `saveConflict` |
| `src/web/http/middleware/session.js` | web | `requireUser` (holds the session repository, as before); `setSessionCookie(res, token, maxAgeSeconds)` |
| `src/web/realtime/handlers.js` | web | handshake and session sweep (session repository), edit relay (no load), join through U14 with the socket mapping, U15 after a successful session lookup |
| `server.js` | composition root | builds the adapters, `createApplication`, AuthService, the real-time handlers, `createApp(deps)`; the 60 s sweep timer |

## 4. Status
Phase 5 is complete: plan `761d394`, handoff `4924a09`, 5a `3113e16`, 5b `e554fdf`, 5c `49e6145`, 5d `78c0100`, 5e one commit made only when the architect says so. Branch `CollabDoc`, not pushed. After every sub-phase commit the clean-checkout and clone-mode deploy tests passed.

### Proven by an automated test
| Claim | Test | Last result and limits |
|---|---|---|
| AC1: each document route makes exactly one use-case call with the exact plain input and returns its output byte for byte; each auth route makes one AuthService call; `createApplication` exposes the 15 use cases and `dispatch` only | `unit/route-shape.test.js` | Pass |
| AC2: every use-case output is plain data; the six shapes are byte-identical to Phase 4, key order included | `unit/application-*.test.js` (plain check), `unit/golden-shapes.test.js`, `unit/key-pins.test.js`, `unit/application-mappers.test.js` | Pass; the golden tests were written and seen passing on the Phase 4 code in 5a (P5-D2), and are hash-pinned |
| AC3/NFR1 and the whole import matrix: application, web, composition, infrastructure, domain rules | `unit/layers.test.js` (12 checks) | Pass. **Limit:** a text scan of literal `require` calls; a computed require or dynamic `import()` is left to review |
| AC4: every `DomainError` and `ApplicationError` code -> one status and body; `route()` does not turn an application error into 503; the conflict metric only with `shared` | `unit/error-table.test.js` | Pass |
| AC4 socket side: every join outcome -> its ack (`not_found`, `invariant` logged, `unavailable` logged) | `unit/socket-mapping.test.js`, frozen `realtime-phase4`, `api/realtime-auth`, `stack/auth` | Pass |
| AC5: one effect per event type; no effect without dispatch; the `saved` payload exactly as in Phase 2 | `unit/application-dispatcher.test.js`, `application-documents.test.js`; frozen `api/realtime.test.js`, `api/revisions.test.js`, `stack/access-live-phase4.test.js` | Pass |
| No phantom events: a write that returns null, throws, loses a delete race, or a commit that fails after `decide` dispatches nothing | `unit/application-documents.test.js`, `application-sharing.test.js`, `application-revisions.test.js` | Pass |
| P5-D4 deliberate change: a save or delete whose effect throws answers 200 / 204, one log line, counted kind `unhandled` | `unit/effect-error.test.js` | Pass |
| Behaviour stable vs Phase 4: lost-write reload, status order, U8 privacy order, U13 right before the revision lookup, conflict details, the auth callback outcomes and cookies, the login 500 on an unexpected throw | the use-case tests, `effect-error.test.js`, frozen `handlers-docs`, `handlers-phase4` (7c-9), `handlers-auth`, `api/sharing-rights` | Pass |
| U14 / U15: `canEdit` per level; errors thrown; one level lookup; position matching; live-session input only; nothing disconnected on a failed lookup | `unit/application-realtime.test.js`, `socket-mapping.test.js`, frozen `realtime-handlers`, `realtime-phase4` | Pass |
| AC6: Phase 1-2 files unchanged since `296990d`; every test file at `91fe0fd` unchanged except the allow-list (deleted / modified / floors); the 5a characterization files match their sha256; no skip, todo or only | `unit/prior-tests-unchanged.test.js`, `unit/phase4-tests-unchanged.test.js` | Pass. **Limit:** needs the git history; tracked files only |
| AC6: no group runs fewer tests than its floor, none fails, skips or has a todo | `tests/run.js` + `tests/test-counts.json` | Pass; floors unit 227, docs 2, api 99, load 3, stack 38 |
| AC6: all tests pass | the whole `DEPLOY_SOURCE=worktree npm test` | Pass, end of 5d (section 7); 5e changed no code the server runs |

**Mutation checks: 53, all caught** (each broke the code on purpose, confirmed a test failed, then restored it).
- **5a (19):** the guard (6): a changed frozen Phase 4 file, a changed re-frozen Phase 3 file, a "deleted" file restored, a floor lowered, a planted skip, a golden test edited (amendment); the golden tests: one key reordered in `toDoc`; the layer rules (12: 11 of P5-D5's 12, plus the ratchet stale-entry check of the P5-D5 amendment): a use case requiring `express`, `../web/ids`, an adapter, `node:fs`; a route file requiring a domain file and a port; an infrastructure file requiring the application; `app.js` requiring an adapter; a level name in the application; `Date.now()` in the domain; a second `pg` import; the ratchet's stale-entry check (a listed import removed).
- **5b (15):** dispatch before the write (U2, U4, U5); dispatch inside `decide` (U9); the dispatcher catch removed; a mapper spreading its input; a mapper key reordered; U13 counting conflicts; U13 fetching the revision before the right check; U4's lost write without the reload; an effect-map entry removed; U3 returning the `Document`; `express` in `dispatcher.js`; U8 answering `no_account` before the domain; U8 calling `changeAccess` before the lookup.
- **5c (11):** a route calling two use cases; a route changing the output; `conflict` mapped to 400; `route()` without the `ApplicationError` pass-through; `saveConflict` not set; the `unhandled` kind dropped; the dispatcher catch removed; the state comparison skipped; a domain import in `docs.js`; `createApplication` leaking `loadDocument`; the login route back in `route()`.
- **5d (8):** an invariant mapped to `unavailable`; U15 without the edit-right comparison; U15 disconnecting on a failed lookup; U15 after a failed session lookup; **P5-D5 check 11** (an empty `src/application/`); U15 matching by the returned id; U15 given dead connections; join without the null guard.
- Every sub-phase also had a fresh reviewer (only the code and the records); no blocker was found; every should-fix was fixed with a test and a mutation check, or recorded.

### Measured (not pass/fail beyond the existing 200 ms limit)
- **Write p95, final before/after (P5-D4)** (paired runs in one session, alternating A/B, three each; A = `91fe0fd`, Phase 4 as built; B = `78c0100`, Phase 5 as built; the frozen load test, 60 s window):

  | Rate | Median A | Median B | B / A |
  |---|---|---|---|
  | 100 writes/s | 9.5 ms | 9.3 ms | **0.98x** |
  | 400 writes/s | 10.5 ms | 10.6 ms | **1.01x** |

  Within run-to-run noise; P4-D5's "roughly doubles" trigger is far away. Accepted by the architect (2026-11-23).
- **Full-run time:** about 1411 s before Phase 5, 1377 s after 5a, 1403 s after 5b, 1391 s after 5c, 1409 s after 5d (stack 988 s, 16.5 min). Under the P5-D7 trigger (30 min, stack 20 min).

### Assumed (not proven by a test)
- **The dispatcher's own cost** cannot be isolated: the paired runs measure all of Phase 5 together.
- 10x scale cannot be measured on this machine (carried from Phase 4); Phase 5 adds no I/O to the request path, so it does not change the P4-D5 / P4-D7b sizing.
- The in-memory implementations match Postgres beyond the contract cases (carried from P3-D4); the use-case tests run on them.
- Carried: NFR4 (10x) from sizing math only; the fake WorkOS matches the real API between opt-in runs; Linux only.

## 5. Known shortcuts and gaps
- **Effects are best-effort, in process:** a crash after the commit loses the `saved` broadcast or the disconnect; repaired by the client's resync (R2) and the access sweep, never retried (P5-D4, no outbox). The first durable consumer (emails, audit, search) reopens C3 with an outbox.
- **An effect-error log line has no `requestId`** (accepted, P5-D4 note).
- **The conflict metric is counted on the HTTP path only** (P5-D3 M1); a restore's conflict is not counted, by design.
- **The sweep's gateway must be the application's** (`sweep(gateway)` disconnects dead sessions through its argument, U15 through the application's `realtime`; `server.js` and the test app pass the same object). A `disconnectLocal` throw during the access check is logged as `access sweep skipped`, kind `storage` (P5-D1 amendment D2a).
- **The ops routes are a documented AC1 exception:** each calls one infrastructure object directly (`storage.ping`, `stats`, `metrics`).
- **The real-time handlers and `requireUser` still hold the session repository** (D1a): no domain decision there, but the web layer is not repository-free.
- **`documents.js` exports its shared steps** (`loadDocument`, `afterLostWrite`, `staleToConflict`, `plainRows`) for the other use-case files; `createApplication` does not pass them on (checked by a test), but nothing stops a direct import inside `src/application/`.
- **No compile-time types:** six mappers and plain inputs are kept in step by tests and JSDoc only; the golden tests fail on any key reorder, even a harmless one (on purpose).
- **The layer scans see literal `require` calls only;** computed requires and dynamic imports are left to review.
- **The P5-D6 allow-list still opens two files** (`tests/fakes/test-app.js`, `tests/unit/public-collision.test.js`); the re-baseline at the start of Phase 6 closes it.
- **The AC5 revision tests still wait 61 s** for the 1-minute change-of-saver floor (P4-D4, accepted).
- Carried from Phase 4: a delete landing between the join's access check and its room join is seen only at the next sweep; `access/me` has no timeout; a 404 from `access/me` keeps the page editable until R8; `kind="invariant"` appears in `app_errors_total` only on its first occurrence; email probing on the share route (rate-limited per session); a disconnect closes the whole socket; the revision insert shares the save transaction (P4-D5 5a).
- Carried from Phase 3 and 2: the inbound `X-Request-Id` is not trustworthy; static files before the ops routes (guarded); no tracing or request ID on socket events; no TLS and no own Google OAuth client before go-live; open risk P2-E8 (WorkOS-side deletions reach our sessions only through the README runbook); no notification channel; one host; `scripts/workos-hash.js` and the historical staging check kept until the architect decides; the test stacks' Prometheus DNS search domain.
- **Phase 6 analysis only (worksheet scope):** CQRS, event sourcing, microservices extraction; the rate-limiting / CORS middleware deferred in Phase 3; a `level` on `GET /api/docs` (DEL-1's revisit trigger); an error envelope with `code` / `requestId`.

**Lessons for Phase 6 (method):**
- Write characterization tests against the old code before moving it, and pin them (hash) so the proof cannot change with the code.
- Compare performance only with paired runs in one session.
- A mutation that leaves behaviour unchanged is not a check: in 5b the first M7 moved a lookup but not its null check, and the test rightly stayed green; redone, it was caught.
- Verify reviewer and agent claims against the code (P5 plan: two of three perspectives were wrong about H9).

## 6. What Phase 6 must keep stable (the as-built contracts)
Everything Phase 5 kept from Phase 4 (`phase4-summary.md` section 6, unchanged): the document and list shapes; every route and its contract (C1-C15 with their Phase 4 meaning, the access and revision routes); `X-Request-Id` on every HTTP response; the version/409 mechanism; the status order 401 -> 503 -> 401 -> 400 -> 404 -> 403 -> 400 -> 409 -> 503 and every error body; the sockets (join ack `{ ok: true }`, `saved` payloads, server-initiated disconnects, the access sweep); the client rules R1-R9 and `design-standards.md`; the identity model; the nginx share limit; the metric names. Plus, as built in Phase 5:

**Two behaviour changes, both approved:**
- **P5-D4 (approved in the plan):** an effect that throws after a committed write answers as usual (200 / 204), is logged once and counted as `app_errors_total{kind="unhandled"}`; in Phase 4 a synchronous throw answered 503.
- **P5-D1 amendment D2a (approved in 5d):** a `disconnectLocal` throw during the access sweep is now caught by the timer and logged as `access sweep skipped` (kind `storage`), instead of escaping `setInterval` as an unhandled rejection, which by default ends the Node process.

**Layering (P5-D5, checked by `tests/unit/layers.test.js`):**
- `src/domain/` imports only inside `src/domain/` (banned globals unchanged);
- `src/application/` imports only `src/application/`, `src/domain/` and `node:crypto`; ports are injected;
- `src/web/` imports `src/web/`, `src/application/`, `src/infrastructure/errors.js` and `log.js`, and from the domain only `errors.js`; Express only in `app.js`;
- `src/infrastructure/` imports nothing from web, domain or application; libraries only in `adapters/`, one site each;
- only `server.js` imports adapters; it is the only composition root.

**Application API:** `createApplication({ documents, revisions, users, sessions, realtime, now, log })` returns `listDocuments`, `createDocument`, `getDocument`, `saveDocument`, `deleteDocument`, `getMyAccess`, `listAccess`, `shareDocument`, `leaveDocument`, `removeCollaborator`, `listRevisions`, `getRevision`, `restoreRevision`, `joinDocument`, `checkLiveAccess`, `dispatch`. Use cases take plain input and return mapper output or nothing, never a domain object; they pull events only after the write resolved.

**Errors:** `ApplicationError(code, message, details)` with `not_found`, `revision_not_found`, `conflict` (`details: { currentVersion, shared? }`); the error mapper's one table for both code sets; the join handler's socket mapping; `route()` passes `AppError`, `DomainError`, `ApplicationError`.

**Dispatcher map:** `DocumentSaved` -> `saved { docId, version, hash }`; `DocumentRestored` -> the same plus `restored: true`; `CollaboratorLevelChanged` and `CollaboratorRemoved` -> `disconnectFromDoc(docId, userId)`; `DocumentDeleted` -> `disconnectFromDoc(docId)`; `DocumentCreated`, `CollaboratorAdded` -> none.

**Wiring:** `createApp(deps)` with `{ config, log, metrics, storage, sessions, application, auth }` and an optional `clock` (tests; `Date.now` otherwise); `createRealtimeHandlers({ sessions, application, log })`; `createAuthService({ storage, users, sessions, identity, realtime, publicOrigin })` with `startLogin`, `completeLogin`, `logout`, `me`.

**Interfaces:** the ports are unchanged from Phase 4 (`phase4-summary.md` section 6); a change changes the contract file and both implementations, with approval.

**Tests:** every AC test keeps its meaning. Phase 1-2 files are frozen against `296990d`; every test file at `91fe0fd` is frozen except the P5-D6 allow-list; `tests/unit/golden-shapes.test.js` and `tests/unit/key-pins.test.js` are pinned by sha256. **P5-D6's "Revisit when": Phase 6 starts a new baseline at the last Phase 5 commit** (the allow-list and the pinned list are re-baselined with it); that is a Phase 6 decision. The count floors only rise. P5-D7's trigger includes the start of Phase 6.

## 7. How to run the tests
Prerequisites: Linux, Docker with Compose v2, Node 22, network access for image pulls. No `.env` is needed for `npm test`.

```bash
npm ci
```
Fast, no infrastructure (about 1 s):
```bash
npm run test:unit
```
Everything (unit, docs, api, load, stack; about 23.5 min at the end of Phase 5):
```bash
npm test
```
To test uncommitted changes (the deploy and clean-checkout tests otherwise clone the committed state):
```bash
DEPLOY_SOURCE=worktree npm test
```
One stack test file (on its isolated test stack):
```bash
node --test --test-concurrency=1 tests/stack/co-edit-two-users.test.js
```
Opt-in, against a real WorkOS staging environment (reads the keys from `.env`):
```bash
npm run test:workos
```
Clean up an interrupted run only with `docker compose -p <test project> down` for the named test project, never the dev project `collabdocs`. When piping `node --test`, use `--test-reporter=spec` (piped output is TAP otherwise).

Last full run (end of 5d, `DEPLOY_SOURCE=worktree npm test`, exit 0; the unit group then had 224 tests, 227 after the 5d review fixes, which were run again with the api group and the real-time stack tests, 109/109):

| Group | Tests (floor) | Time |
|---|---|---|
| unit | 224 (224) | 0.9 s |
| docs | 2 (2) | 0.1 s |
| api | 99 (99) | 70.9 s |
| load | 3 (3) | 349.0 s |
| stack | 38 (38) | 987.6 s |
| **total** | 366 | **about 1409 s (23.5 min)** |
