# Phase 4 summary (input for Phase 5)

Sources of truth: `architecture-decisions.md` (every decision in the 5-field format, the Phase 4 requirements, the dated amendments, and the **approved as-built cumulative diagram** at the top of the file, approved 2026-11-20, with its list of differences from the target). Plan, option analysis and the details settled per sub-phase: `phase4-plan.md` (section 5 timing and write p95, section 6 the approved target diagram, section 7 the test plan, sections 8.0-8.4 the details settled by the architect). Sub-phase history: `phase4-handoff.md`. Together with `architecture-decisions.md`, this file is the sole input for a fresh Phase 5 session. It keeps "proven by a test" and "assumed" apart.

## 1. Requirements (Phase 4)
In Phase 4 documents, FRn/NFRn/ACn mean Phase 4 ids; earlier ids carry their prefix (P2-, P3-).

| Id | Requirement | How it is met |
|---|---|---|
| FR1 | Business rules live in pure domain objects, not in route handlers | `src/domain/` (rich aggregate, P4-D2); handlers load, build the Document, ask it, write back; check (4) of `domain-boundary.test.js` finds no owner field or level name in `src/http/` or `src/realtime/` |
| FR2 | Sharing: several users per document, levels and grant rules enforced by the domain | Owner, Editor, Viewer with one rights table (P4-D3); `share`, `unshare`, `leave`, cap of 50; access routes and `share.html` (P4-D7c) |
| FR3 | Version history is first-class; restore never destroys history | Revision aggregate, append-only, written in the same transaction as the save (P4-D4, P4-D5 5a); list, read, restore routes and `history.html` |
| FR4 | One way to answer "can this user do X to this document?" | `Document#can` / `assertCan` (404 for a non-member, then 403), used by every route and the real-time join; the sweep uses the same `AccessLevel` table |
| FR5 | The domain emits events for material actions; not consumed yet | Seven frozen events collected by the aggregate, `pullEvents()` (P4-D6); no consumer (Phase 5) |
| NFR1 | Pure domain: no infrastructure or framework imports | Relative imports inside `src/domain/` only; banned globals (P4-D7a, amended 2026-11-19 with four more) |
| NFR2 | Domain rules tested with plain values | Domain unit tests build `Document` from plain values; no database, HTTP, socket or fixture |
| NFR3 | The domain suite runs in milliseconds | `domain-speed.test.js` asserts under 1 s; the whole unit group (134 tests) takes about 0.6 s |

| AC | Acceptance criterion | Test |
|---|---|---|
| AC1 | Domain layer with no infrastructure imports | `tests/unit/domain-boundary.test.js` |
| AC2 | Document enforces its invariants; an invalid Document throws a domain error | `domain-document`, `domain-values` unit tests; the shared title case table (`tests/contract/title-cases.js`) on both storage implementations, including Postgres |
| AC3 | Permission checks through domain methods only | `tests/api/sharing-rights.test.js` (full rights table x every route, status order); check (4) of `domain-boundary.test.js` |
| AC4 | Two different users co-edit in real time | `tests/stack/co-edit-two-users.test.js` (owner + Editor via the fake WorkOS, through nginx across both replicas, R1 deltas both ways, a collision as two PUTs on one version: one 200, one 409) |
| AC5 | History is queryable and restore works (creates a new revision, keeps the rest) | `tests/api/revisions.test.js`; the P4-D4 triggers in domain unit tests |
| AC6 | Domain unit tests cover invariants, permissions and revisions, no infrastructure | the domain unit suite; `domain-speed.test.js` |
| AC7 | All Phase 1, 2, 3 tests pass; prior tests changed only where sharing requires it, never skipped | the full `npm test`; `prior-tests-unchanged` (Phase 1-2, `296990d`); `phase3-tests-unchanged` (Phase 3, `d651e63`, allow-list); the skip/todo/only check; count floors |

Quality-attribute ranking: Performance > Resilience > Scalability > Consistency > Maintainability.

## 2. What was decided (all approved by the Software Architect, 2026-11-19)
Full text in `architecture-decisions.md`, Phase 4 section.
- **P4-D1 Ubiquitous language:** eight business terms and one naming rule.
- **P4-D2 Entities vs value objects:** Document is the aggregate root (rich aggregate); Collaborator, AccessLevel, Title are value objects; one construction path (`create` / `load`).
- **P4-D3 Permission model:** Owner, Editor, Viewer; one rights table; at most 50 collaborators; collaborators do not see each other's emails.
- **P4-D4 Revisions, restore, delete, conflicts:** a revision holds the replaced text, recorded on time (10 min) or on a change of saver (1-min floor), never version 1, no duplicate; restore records `before_restore` and needs the version the client saw (stale -> 409); delete removes the history.
- **P4-D5 Aggregate boundaries:** Document holds grants and the revision summary; Revision is its own aggregate written in the same transaction (deliberate exception); a PUT loads the full Document (5b-1); grant changes under a row lock. **Amended 2026-11-20:** the "write p95 roughly doubles" trigger is measured only with same-session paired runs (A/B alternating, 3 + 3, medians compared).
- **P4-D6 Domain events:** seven events, collected and pulled, not consumed.
- **P4-D7a Domain folder and second import rule:** `src/domain/`, relative imports only, banned globals (amended 2026-11-19: `crypto`, `performance`, `setImmediate`, `queueMicrotask`).
- **P4-D7b Storage port, schema 005:** a plain-data port; one-statement CTE save; `changeAccess(decide)` with `FOR UPDATE`; `listForUser`; migration 005 (title pre-check, `document_access`, `revisions`, summary columns, backfill); pool 20 and `db_pool_waiting`.
- **P4-D7c Routes, contract changes, client rules, sockets, UI:** new meaning of the existing routes, the access and revision routes, the domain error table and status order, invariant 500, the share rate limit, `disconnectFromDoc` plus the access sweep, R6b-R9, `share.html` and `history.html`; amended by 7d-6 and 7d-7.
- **P4-D7d Prior tests and the AC4 guard:** no frozen file changed; Phase 3 tests changed in place with an old-claim -> new-test mapping; the second guard; count floors and the frozen runner; R6b on `restored: true` only; R9 on load and after a server-initiated disconnect, with a fallback that keeps the mode.
- **Details settled inside these decisions** (not new decisions): `phase4-plan.md` 8.1 (4a: A-F), 8.2 (4b: 1-6), 8.3 (4c: 1-7, including `Document.create({ creatorId })`, `toRecord()`, the retired overflow claim, "Invalid user id"), 8.4 (4d: 1-6 and the review fixes).
- **P3-A revisit (2026-11-19):** keep `npm test` as it is for Phase 4; new trigger: the start of Phase 5 or a full run past about 25 minutes, whichever comes first.

## 3. Architecture (as built)
The approved as-built diagram is the **"Architecture diagram (cumulative)"** at the top of `architecture-decisions.md`; its legend lists the eight differences from the target. New outside the app: migration 005 and `wipe-data.sh` covering the new tables; the nginx share limit. Inside each replica:

| Path | Layer | What |
|---|---|---|
| `src/domain/` | domain | `document.js` (aggregate root), `revision.js`, `access-level.js` (rights table), `title.js`, `events.js`, `errors.js` (`DomainError`, 13 codes); imports nothing outside the folder |
| `src/web/http/routes/docs.js`, `src/web/realtime/handlers.js` | web | load plain data, `Document.load`, ask the domain, write plain data back; no permission rule of their own |
| `src/web/http/middleware/error-mapper.js` | web | one table from `DomainError` code to 404 / 403 / 400 / 409 / 503 / 500 |
| `src/infrastructure/ports/storage.js`, `src/infrastructure/ports/realtime.js` | abstraction | plain-data storage port (no owner-conditioned method left); `disconnectFromDoc`; `localConnections()` with user and joined documents |
| `src/infrastructure/adapters/postgres.js`, `socketio.js`, `prometheus.js` | adapters | CTE save, `FOR UPDATE`, `levelsFor`, pool 20; per-user rooms and lower-case ids; the two new metrics |
| `public/doc.html`, `share.html`, `history.html` | presentation | R6b-R9; owner's access list; revisions and restore |

**Paths updated 2026-11-22** (source-tree side task, SRC-D1 in `architecture-decisions.md`): `src/` is grouped into `src/domain/`, `src/infrastructure/` (`ports/`, `adapters/`, `errors.js`, `log.js`) and `src/web/` (`app.js`, `http/`, `realtime/`, `ids.js`). Sections 3 and 6 use the new paths; the other sections keep the paths as they were in Phase 4.

## 4. Status
Phase 4 is complete: plan `e58c5f7`, 4a `007fa97`, 4b `eb7c3fc`, 4c `c4ae91a`, 4d `a8518d7`, 4e one commit made only when the architect says so. Branch `CollabDoc`, not pushed.

### Proven by an automated test
| Claim | Test | Last result and limits |
|---|---|---|
| AC1: no import outside `src/domain/`, no banned global | `unit/domain-boundary.test.js` | Pass. **Limit:** a text scan; it sees literal names only (an aliased global would pass), as the Phase 3 import scan |
| FR1/AC3: no owner field or level name in `src/http/` or `src/realtime/` | `domain-boundary.test.js` check (4) | Pass. **Limit:** a name check; a rule written without those names is caught only by review and the rights-table tests |
| AC2: every invariant throws a `DomainError`; a stored row that breaks one is 500, `kind="invariant"` (a socket join answers `not_found`) | `unit/domain-*.test.js`, `unit/handlers-phase4.test.js`, `unit/realtime-phase4.test.js` | Pass |
| AC2 database side: the title rule is the same in the domain and in Postgres | `title-cases.js` through `documents.contract.js` on both implementations | Pass |
| AC3: rights table x every route, status order 401 -> 503 -> 401 -> 400 -> 404 -> 403 -> 400 -> 409 -> 503 | `api/sharing-rights.test.js` | Pass |
| AC4: two users co-edit live across both replicas; collision 409 | `stack/co-edit-two-users.test.js` | Pass; deterministic (8.4 point 6) |
| AC5: list, read, restore with `before_restore`, stale restore 409, `saved` with `restored: true` to other tabs | `api/revisions.test.js` | Pass; waits 61 s for the 1-minute floor (accepted) |
| A 409 leaves no revision; two concurrent shares at 49 collaborators: exactly one wins; list equals `canRead` | `contract/documents.contract.js` on both implementations | Pass |
| Grant changes hold a row lock; no connection left "idle in transaction" after a `decide` error | `contract/postgres-lock.run.js` | Pass; deterministic (a held lock) |
| Migration 005 stops on a too-long title and changes nothing; backfill only for `version > 1`; deleting a collaborator succeeds | `stack/storage-phase4.test.js` | Pass |
| Level change, removal, leave, delete disconnect the right sockets on both replicas; with Redis stopped the sweep disconnects a removed member | `stack/access-live-phase4.test.js`, `unit/realtime-phase4.test.js` | Pass |
| Share rate limit answers 429 | `stack/sharing-phase4.test.js` | Pass |
| R6b only on `restored: true`; R7 and R8 banners keep the text; R9 Viewer mode; fallback keeps the mode on 503; `share.html`, `history.html` flows | `api/ui-phase4.test.js` (fake DOM) | Pass; the frozen UI tests (d) and (e) still pass |
| `doc_save_conflicts_total{shared}` and `db_pool_waiting` on `/metrics/prometheus`; `/metrics` JSON unchanged | `unit/metrics-phase4.test.js`, stack 7c-9 test, frozen `observability.test.js` | Pass |
| AC7: Phase 1-2 files unchanged since `296990d`; Phase 3 files unchanged since `d651e63` except the allow-list; no skip, todo or only | `unit/prior-tests-unchanged.test.js`, `unit/phase3-tests-unchanged.test.js` | Pass |
| AC7: no group runs fewer tests than its floor, none fails, skips or has a todo | `tests/run.js` + `tests/test-counts.json` | Pass; floors raised in 4e to unit 134, docs 2, api 99, load 3, stack 38 |
| AC6/NFR3: the domain suite runs in under 1 s | `unit/domain-speed.test.js` | Pass; the unit group takes about 0.6 s |
| AC7: all tests pass | the whole `DEPLOY_SOURCE=worktree npm test` | Pass, end of 4e (section 7 for times) |

**Mutation checks: 116, all caught** (each broke the code on purpose, confirmed a test failed, then restored it).
- **4a (37):**
  - boundary scan (8): a domain file requires `node:crypto` or `../errors`; `Date.now()`, `(new Date)`, bare `Date()`; `import(`; `globalThis`;
  - the P4-D7a amendment (4): `crypto`, `performance`, `setImmediate`, `queueMicrotask` in domain code;
  - title (4): `.length` instead of code points; one character dropped from or added to the trim set; ASCII-only trim;
  - save and restore (7): new text recorded instead of the replaced text; no change-of-saver trigger; no 1-minute floor; version 1 recorded; duplicate after a restore; no version-limit check; no `before_restore`;
  - invariants on load (5): 51 collaborators, the owner as a collaborator, `updatedAt`, `grantedAt`, half-filled revision summary;
  - rights (6): 403 and 404 swapped; a Viewer may edit; no cap; a same-level re-grant emits an event; the owner may leave; `no_account` before the right check;
  - events (1): `content` added to `DocumentSaved`;
  - guards (6): a changed Phase 3 test; a changed frozen test; `.skip`; `{ skip }`; a `skip` that is not the first option; a changed `package.json` script;
  - runner (3): a glob matching nothing; a planted skip; a planted todo.
- **4b (33):**
  - in-memory (12): a stale version still writes; revisions before the version check; the list ignores grants; revoke does nothing; no title rule; delete keeps revisions; the fake's own clock; a `decide` error swallowed; summary not updated; case-sensitive `findByEmail`; an `await` between load and write; the gauge ignores its source;
  - Postgres (21): revisions inserted on a version mismatch; a `decide` error wrapped as storage; the list ignores grants; the database's `now()` in `create` and in `saveContent`; summary not set from the revision; no `FOR UPDATE` (3 runs); no `ROLLBACK`; 005 without its pre-check; backfill for every version; grants not cascading on user delete; revisions blocking user delete; the trim set without U+3000; without U+1680; length in bytes.
- **4c (17):**
  - unit (13): an owner check back in a handler; the mapper sends `not_member` to 403, `invalid_stored_state` to 503, `limit_reached` to 400; `route()` turns a `DomainError` into 503; a restore without `restored: true`; a PUT with it; a 409 not counted; the access log drops `saveConflict`; a lost write answered 409 without a second read; a level name in `src/http/`; no domain re-check after a lost write; the delete result ignored;
  - real stack (4): the mapper sends `forbidden` to 404; restore fetches the revision before the right check; `prometheus.js` ignores `saveConflict`; nginx without the share limit.
- **4d (29):**
  - unit (16): join ignores `canRead`; the relay ignores the stored right; the ack carries `canEdit`; the sweep without the access re-check; a failed lookup disconnects everyone; the sweep ignores a changed edit right; no disconnect on a level change, a removal, a leave, a delete (4); a disconnect on a same-level re-grant; an invariant answered `unavailable`; a level name in `src/realtime/`; no canonical id in the fake gateway; the relay without the canonical id; the sweep matching by returned id;
  - real stack and frozen UI tests (13): R6b ignores `restored: true`; R6b on any `saved` (frozen test (d)); R7 and R8 back to the alert (2); a Viewer's page editable; the R9 fallback goes read-only on 503; R9 on every reconnect (frozen test (e)); the ack carries `canEdit`; a per-user disconnect closes everyone's sockets; no canonical id (missed at first because the 2 s sweep closed the socket anyway; the test was strengthened); the sweep without the re-check with Redis down; `levelsFor` without `ORDER BY`; `history.html` restoring with a fresh version.

### Measured (not pass/fail beyond the existing 200 ms limit)
- **Write p95, final before/after** (paired runs in one session, alternating A/B, three each; A = the 4a commit `007fa97` with the Phase 3 handlers, B = the as-built code `a8518d7`; 60 s window of the frozen load test; `phase4-plan.md` 5.1):

  | Rate | Median A | Median B | B / A |
  |---|---|---|---|
  | 100 writes/s | 7.6 ms | 9.3 ms | **1.22x** |
  | 400 writes/s | 6.6 ms | 10.5 ms | **1.59x** |

  P4-D5's "roughly doubles" trigger has not fired; every run is far under 200 ms. Accepted by the architect (2026-11-20).
- **Full-run time:** about 1185 s at the start of Phase 4, 1207 s after 4b, 1288 s after 4c, about 1420 s after 4d and 4e (section 7).

### Assumed (not proven by a test)
- **The cause of the write p95 cost** is the read before every PUT (P4-D5 5b-1, the full Document load). It is the only extra work on the PUT path, but it was not measured on its own.
- 10x scale (pool 20 per replica, the extra read per PUT, the size of the sweep's lookup) cannot be measured on this machine; it rests on the P4-D5 and P4-D7b sizing.
- The in-memory implementations match Postgres beyond the contract cases (carried from P3-D4).
- Carried from Phase 2/3: NFR4 (10x) from sizing math only; the fake WorkOS matches the real API between opt-in runs; Linux only.

## 5. Known shortcuts and gaps
- **Delete during a join (4d review, accepted):** a socket joins its per-user room before the access check; a document delete landing exactly between the check and the room join is not seen by that socket until the next sweep (60 s in production).
- **`access/me` has no timeout (4d review, accepted):** a hung fetch means the page never joins real-time. A database outage still answers 503 within the pool's 2 s connection timeout, so the R9 fallback (keep the mode) works for that case.
- **A 404 from `access/me` keeps the page editable until R8 (4d review, accepted):** the page learns it lost access only when its next save gets 404.
- **The AC5 tests wait 61 s** for the 1-minute change-of-saver floor, a fixed constant (P4-D4); accepted in 4c. They are most of the api group's 71 s.
- **Write p95 +60% at 400 writes/s** (section 4); accepted; the trigger is P4-D5's "roughly doubles".
- **The full suite is at 23.7 min, near the 25-min P3-A trigger (open point for the start of Phase 5):** 1423 s at the end of 4e (stack 981 s, load 350 s). P3-A's revisit is due at the start of Phase 5 in any case.
- **`kind="invariant"` appears in `app_errors_total` only on its first occurrence** (not zero-initialised; a guarded Phase 3 test pins the fresh output).
- **Email probing:** the share route still tells the owner whether an email has an account; the nginx limit (10 per minute per session, burst 10) slows probing per session, not per user (a new session gets a new budget).
- **A disconnect closes the whole socket**, including another document it joined (accepted, 8.4 point 5).
- **Events are emitted and dropped:** `pullEvents()` has no caller that consumes them (Phase 5, P4-D6).
- **Handlers still orchestrate:** load, build, ask, write, broadcast and metrics live in the route and real-time handlers (Phase 5 use cases).
- **The revision insert shares the save transaction** (P4-D5 5a), a deliberate exception to "one aggregate per transaction".
- **The guards' limits:** both need the git history; they check tracked files only; the scans see literal names only.
- Carried from Phase 3: the inbound `X-Request-Id` is not trustworthy; static files before the ops routes (guarded); `?provider=toString` accepted on login (Phase 5 input validation); no tracing or request ID on socket events.
- Carried from Phase 2: no TLS (go-live requirement); our own Google OAuth client before go-live; open risk P2-E8 (WorkOS-side deletions reach our sessions only through the README runbook); no notification channel; one host; `scripts/workos-hash.js` and the historical staging check kept until the architect decides; the test stacks' Prometheus DNS search domain.

**Lesson for Phase 5 (method):** compare before/after only with paired runs in one session. In 4c, comparing against the 5.1 baseline said 0.94x, because the same 4a code measured 11.1 ms (400/s) in the 5.1 session and 6.6 ms in the 4e session: drift between sessions was larger than the Phase 4 effect.

## 6. What Phase 5 must keep stable (the as-built contracts)
Everything Phase 4 kept from Phase 3 (`phase3-summary.md` section 6): C15 (`X-Request-Id` on every HTTP response), the layering (libraries only in `src/infrastructure/adapters/`, `server.js` the only composition root, `createApp(deps)`; since SRC-D1 also: `src/infrastructure/` imports nothing from `src/web/` or `src/domain/`), the identity model (WorkOS proves identity, our opaque `sid` session authorizes; logout revokes at once and closes the session's sockets), the fake WorkOS as the identity test double. Plus, as built in Phase 4:

**Document shape** unchanged: `{ id, title, content, version, createdAt, updatedAt }` (`ownerId` not exposed); the list shape unchanged.

**Existing routes, new meaning:**
- `GET /api/docs`: own and shared documents.
- `GET /api/docs/:id`: any member; a non-member gets 404 (C3).
- `PUT /api/docs/:id`: Owner and Editor; a Viewer gets 403 `{ "error": "Forbidden" }`; the version/409 mechanism unchanged.
- `DELETE /api/docs/:id`: Owner only; other members get 403.
- `POST /api/docs`: a title over 200 code points gets 400 `{ "error": "Title is too long" }`; "Title is required" unchanged.

**New routes:**
- `GET /api/docs/:id/access/me` -> `{ "level": "owner" | "editor" | "viewer" }`, any member.
- `GET /api/docs/:id/access` (owner) -> `[{ userId, email, level, grantedAt }]`.
- `PUT /api/docs/:id/access` `{ email, level }` (owner) -> **200** `{ userId, email, level, grantedAt }`, also for a same-level re-grant (no change).
- `DELETE /api/docs/:id/access/:userId` (owner) and `DELETE /api/docs/:id/access/me` (members) -> **204**, also when there was nothing to remove.
- `GET /api/docs/:id/revisions` (Owner, Editor) -> `[{ number, kind, restoredFrom, docVersion, createdAt, byMe }]`, no emails.
- `GET /api/docs/:id/revisions/:n` -> the same fields plus `content`; a missing revision is 404 `{ "error": "Revision not found" }` (after 404 / 403 on the document).
- `POST /api/docs/:id/revisions/:n/restore` `{ version }` -> the document shape, or 409 when stale.

**Errors and status order:** 401 -> 503 -> 401 -> 400 (input format) -> 404 (not a member) -> 403 (no right) -> 400 (domain rule) -> 409 -> 503 (version limit). Bodies:
- input-format 400s: "Invalid revision number", "Email is required", "Invalid user id"; the restore `version` uses the PUT texts ("Version is required", "Version must be a positive integer");
- domain-rule 400s: "The owner already has full access", "A document can have at most 50 collaborators", "The owner cannot leave the document; delete it instead", "The owner cannot be removed", "Level must be editor or viewer", "No account with that email", "Title is too long";
- a stored row breaking an invariant: 500 `{ "error": "Internal error" }`, `kind="invariant"`; a socket join on such a row answers `not_found`;
- existing 404, 409 (with `currentVersion`) and 503 bodies byte-identical.

**Sockets:** join ack exactly `{ ok: true }`; a PUT's `saved` exactly `{ docId, version, hash }`; a restore's `saved` is `{ docId, version, hash, restored: true }` (additive change, P4-D7c amendment); Viewer edits are dropped by the server; level change, removal, leave and delete disconnect the affected sockets (server-initiated) on every replica through the Redis fan-out; the sweep re-checks access (one batched lookup per replica); document ids are canonical lower-case.

**Client rules:** R1-R6 unchanged; R6b (re-read on `restored: true`, clean tab only); R7 (403: banner, read-only, text kept); R8 (404: banner, text kept); R9 (`access/me` on load, after the draft offer and before join, and after a server-initiated disconnect; Viewer read-only; on failure keep the mode; 401 -> login).

**Edge:** nginx share limit on `PUT /api/docs/*/access` (main and `/_replica` paths), keyed by `sid`, 10 per minute, burst 10, answered 429; the auth limit unchanged.

**Metrics:** `doc_save_conflicts_total{shared}` and `db_pool_waiting` on `/metrics/prometheus` only; `/metrics` JSON unchanged; other metric names unchanged.

**Interfaces:** the plain-data storage port (`documents.create`, `load`, `saveContent`, `changeAccess`, `delete`, `listForUser`, `listAccess`, `levelsFor`; `revisions.list`, `get`; `users.findByEmail`; `poolWaiting()`); `RealtimeGateway.disconnectFromDoc(docId, userId?)` and `localConnections()` with user and joined documents. A change changes the contract file and both implementations, with approval. The domain imports nothing outside `src/domain/`.

**Tests:** every AC test keeps its meaning. Phase 1-2 files are frozen against `296990d`, Phase 3 files against `d651e63` with the allow-list. **Phase 5 should freeze the Phase 4 test files at a new baseline** (the Phase 4 commit) the same way; that is a Phase 5 decision. The count floors only rise.

## 7. How to run the tests
Prerequisites: Linux, Docker with Compose v2, Node 22, network access for image pulls. No `.env` is needed for `npm test`.

```bash
npm ci
```
Fast, no infrastructure (about 1 s):
```bash
npm run test:unit
```
Everything (unit, docs, api, load, stack; about 24 min at the end of Phase 4):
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
Clean up an interrupted run only with `docker compose -p <test project> down` for the named test project, never the dev project `collabdocs`.

Last full run (end of 4e, `DEPLOY_SOURCE=worktree npm test`, exit 0):

| Group | Tests (floor) | Time |
|---|---|---|
| unit | 134 (134) | 0.6 s |
| docs | 2 (2) | 0.1 s |
| api | 99 (99) | 71.4 s |
| load | 3 (3) | 350.0 s |
| stack | 38 (38) | 981.3 s |
| **total** | 276 | **about 1423 s (23.7 min)** |
