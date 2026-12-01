# Phase 4 handoff (input for the implementation session)

Updated 2026-11-22, after the two side tasks that followed Phase 4 (last sub-phase: **4e**) (first written at the end of the Phase 4 PLAN session; updated after each sub-phase). Phase 4 = the domain layer (business rules in pure domain objects, sharing, revision history, domain events). **Phase 4 is done: 4a (`007fa97`), 4b (`eb7c3fc`), 4c (`c4ae91a`), 4d (`a8518d7`) and 4e (`6bbefd6`) are committed; then the UI look side task (`6057899`) and the source-tree side task SRC-D1 (`ea2c20b`, section 11). The latest commit is `ea2c20b`, not pushed. The as-built diagram is approved (2026-11-20). The input for Phase 5 is `phase4-summary.md` with `architecture-decisions.md`; this file keeps the sub-phase history.**

Working rules: `HowToWork.md` (read in full first; it is not committed). Git base: branch `CollabDoc`; Phase 3 ended at `d651e63`, the Phase 4 plan is `e58c5f7`, 4a is `007fa97`, 4b is `eb7c3fc`, 4c is `c4ae91a`, 4d is `a8518d7`, 4e is `6bbefd6`; then the UI look side task `6057899` and the source-tree side task SRC-D1 `ea2c20b`. The latest commit is `ea2c20b`, not pushed.

## 1. Where everything is (read in this order)
1. **`architecture-decisions.md`, Phase 4 section** (`# Phase 4: Domain layer ...`): the ten final decisions P4-D1 to P4-D7d in the 5-field format. Dated amendment notes: P4-D4 4c and P4-D7c (from P4-D7d 7d-6, 7d-7), and **P4-D7a 7a-3** (four more banned globals, from the 4a review). These records are the source of truth; where this file and a record differ, the record wins.
2. **`phase4-plan.md`**: section 6 the approved target diagram; section 7 the test plan; section 8 the sub-phases 4a-4e, **8.0 the test-run rule**, **8.1 the 4a details settled by the architect (points A-F)**; section 5 the baseline timing and the write p95 baseline; sections 4b-4j the carry-over notes per decision.
3. `phase3-summary.md` section 6 (what must stay stable) and section 5 (known gaps), for the Phase 3 baseline.

## 2. Sub-phase order and state
| | Scope | State |
|---|---|---|
| **4a** | `src/domain/` (6 files); domain unit tests; `domain-boundary.test.js` checks (1)-(3); `phase3-tests-unchanged.test.js`; count floors in `tests/run.js` + `tests/test-counts.json` | **done** (section 3) |
| **4b** | migration 005; `src/ports/storage.js`; `postgres.js` (load, one-statement CTE save, `changeAccess` with `FOR UPDATE`, `listForUser`, revisions, `findByEmail`, `create`, `delete`, `listAccess`, pool 20, `db_pool_waiting`); in-memory fake; contract tests (including the shared title case table `tests/contract/title-cases.js` against Postgres); `scripts/wipe-data.sh`; README runbook and pool formula | **done** (details settled: `phase4-plan.md` 8.2) |
| **4c** | handlers call the domain; `route()` and the error mapper for `DomainError`; new routes; 403 / domain-rule 400 / invariant 500; `doc_save_conflicts_total`; nginx share rate limit; check (4) of `domain-boundary.test.js` for `src/http/`; **restore order (section 4)** | **done** (details: `phase4-plan.md` 8.3) |
| **4d** | join and edit via the domain; `disconnectFromDoc`; sweep access re-check; restore `saved` with `restored: true`; `doc.html` R6b, R7-R9; `share.html`, `history.html`; check (4) for `src/realtime/` | **done** (details: `phase4-plan.md` 8.4) |
| **4e** | full run and per-group timing; write p95 before/after (paired); mutation-check list; raise the floors; as-built diagram for approval; then `phase4-summary.md` | **done** (section 10) |

## 3. What 4a built
- **`src/domain/`** (relative imports only, no banned globals): `errors.js` (`DomainError`, 13 codes = the P4-D7c 7c-3 table plus the 4a points), `title.js` (`Title.of` for create, `Title.fromStored` for load; `TITLE_TRIM_CHARS` written out; 200 code points), `access-level.js` (the P4-D3 rights table; `grantable`), `revision.js` (immutable, validates itself; `MAX_VERSION`), `events.js` (seven frozen event factories), `document.js` (the aggregate: one constructor for `create` and `load`; any invariant failure is `invalid_stored_state`; `levelOf`, `can` and shortcuts, `assertCan` (404 then 403), `save`, `restore`, `share`, `unshare`, `leave`, `delete`, `pullEvents`).
- **Interface for 4b/4c** (plain values): `Document.load(state)` takes `{ id, title, ownerId, content, version, createdAt, updatedAt, collaborators: [{ userId, level, grantedAt }], lastRevisionNumber, lastRevisionAt, lastRevisionVersion, lastSavedBy }` (times as `Date`). `save` and `restore` return the `Revision` rows to write (0-1 and 1-2); `share` returns the grant to write or `null` (same-level no-op); `unshare` and `leave` return whether a grant was removed. `share(actor, null, ...)` answers `no_account` after 404 and 403 (point F).
- **Tests** (unit group, 111 tests, about 0.6 s): `domain-document`, `domain-access`, `domain-values` (with the shared title case table and a check that the trim set equals `trim()` over the BMP), `domain-speed` (NFR3, under 1 s), `domain-boundary`, `phase3-tests-unchanged` (allow-list of six files; the one skip exception `tests/workos/staging.test.js`, point A).
- **Runner:** each group's TAP summary is checked against `tests/test-counts.json` (floors unchanged: unit 77, docs 2, api 89, load 3, stack 30; raised in 4e); a failure, skip, todo or cancellation fails the group; the time per group is printed.
- **Mutation checks:** 37, all caught (list in the 4a report; 4e collects them).
- **Fresh reviewer:** no blockers; findings 1, 3, 5, 6, 9 fixed; finding 2 approved as the P4-D7a amendment; finding 7 carried to 4c; finding 8 accepted (the allow-list exempts a file for the whole phase, as 7d-3 approved).
- **Full run** (`DEPLOY_SOURCE=worktree npm test`, exit 0): unit 110 (0.6 s), docs 2 (0.1 s), api 89 (11.8 s), load 3 (349.0 s), stack 30 (801.4 s); about 1180 s in all. The unit count is 111 after the review fixes.

## 4. Carried into 4c (from the 4a review, finding 7)
`restore()` receives an already-loaded `Revision`, so **the restore handler must call `assertCan(user, 'restore')` on the loaded Document before fetching revision n**: a Viewer then gets 403 and a non-member 404 whether or not revision n exists. Recorded in `phase4-plan.md` section 8 (4c row).

## 5. Procedure for every sub-phase
1. Short plan for the sub-phase (files, tests, Phase 3 test mapping) -> architect approves.
2. Implement and test. Every AC test and every risky behaviour gets a **mutation check**.
3. **Fresh reviewer:** an independent agent gets only the code and the decision records.
4. **Test runs (`phase4-plan.md` section 8.0):** while working, only `npm run test:unit`, the api group and the specific stack tests the change touches; **at the end of 4b, 4c, 4d and 4e the full `DEPLOY_SOURCE=worktree npm test`**, with the time per group. While the full run is going, prepare the next step (for example the next short plan) and bring both to the architect together.
5. Report to the architect: decisions needing approval first, then mutation checks, the reviewer's findings, the full-run result with times per group, the old-claim -> new-test mapping for every changed Phase 3 test, `git status` and `git diff --cached --stat`. Stage by explicit path only (`-f` where needed); never stage `.env`, `backups/`, `HowToWork.md`, `phases0-1-study-guide.md`, `.vscode/`; check the staged diff for secrets and personal email. **Commit only when told.**
6. After the commit: run the clean-checkout test and the clone-mode deploy test again (they read the committed state) and report.

Contract or interface changes beyond what the records say, and any change to a frozen test file (Phase 1-2 folders, guarded against `296990d`; Phase 3 files, guarded against `d651e63` with the allow-list), come to the architect as their own decision first.

## 6. Carried risks
- **The one-statement CTE save is unproven on this schema** (P4-D7b 7b-4). 4b proves first: a 409 leaves no revision, the replaced text comes in as a parameter, `RETURNING` gives the new values.
- **"No frozen test file must change" is a prediction**; it held at the end of 4a (no wiring yet). Known pins: `crud.test.js` exact document and list keys; `observability.test.js:87-89` exact `/metrics` JSON keys; `ui-realtime.test.js` (d) and (e); `realtime.test.js:72` exact PUT `saved` payload; join ack exactly `{ ok: true }`. The 4b, 4c and 4d full runs check it.
- **10x cannot be measured on this machine** (pool sizing, extra reads per PUT, sweep lookup size).
- **Full-run time:** about 1180 s at the end of 4a; **about 1207 s at the end of 4b, past 20 minutes**, so **P3-A was brought back to the architect** with the per-group table in the 4b report (stack 825.6 s, load 349.0 s; the three new 4b stack tests add about 36 s).
- **End of 4c:** full run about 1288 s (21.5 min, under the new 25-minute P3-A trigger): api 61.7 s (the AC5 test waits 61 s for the 1-minute change-of-saver floor), load 348.4 s, stack 856.8 s. Write p95 medians 9.3 ms (100/s) and 10.4 ms (400/s), 0.93x the 5.1 baseline.
- **4d facts for 4e:** no owner-conditioned port method is left (`findOne` removed); `levelsFor` added for the sweep; the real-time join asks the domain and stores the edit right (canonical lower-case ids); the client rules R6b, R7, R8, R9 and the pages `share.html`, `history.html` are built; AC4 is `tests/stack/co-edit-two-users.test.js` (deterministic).
- **4c facts for 4d:** `findOne` is the last old port method; only the real-time join uses it (4d removes it with its contract cases). The real-time join is still owner-only, so the 4c AC5 test uses the owner's second tab.
- **4b facts for 4c:** the old port methods `list(where)`, `findOne`, `updateWhere`, `deleteWhere` still exist; the real-time join still calls `findOne` (`src/realtime/handlers.js:56`), and the guarded `tests/unit/contracts.test.js:47-48` calls `documents.list(where)`; both constrain what 4c can remove (raised in the 4c plan).
- **Write p95 noise:** see section 7; P4-D5's "roughly doubles" trigger is judged with the method there.

## 7. Baseline numbers
- Full `npm test` at `d651e63`: 1185 s; per group in `phase4-plan.md` section 5. End of 4a: about 1180 s (section 3).
- **Write p95 baseline (measured in 4a, no handler changed):** median of three runs, 60 s window: **10.0 ms at 100 writes/s (range 9.2-10.3), 11.1 ms at 400 writes/s (range 10.9-14.3)**; see `phase4-plan.md` section 5.1 for the method, the runs, the median and the range per rate (100/s and 400/s). The 4c comparison uses the same method. The handoff's earlier 6.1/7.2 ms figure did not say which rate it came from and is replaced by this baseline.
- **Count floors** (`tests/test-counts.json`): **current: unit 146, docs 2, api 99, load 3, stack 38** (history: unit 77, docs 2, api 89, load 3, stack 30 at the start of Phase 4; raised in 4e to 134/2/99/3/38; unit raised by the UI look side task to 145 and by SRC-D1 to 146).
- Dev database (read-only count, 2026-11-19): 1 document, no title over 200.
- Test stack: the session sweep runs every 2 s (`tests/helpers/compose.js:34`); production 60 s (`server.js:26`, scheduled at `server.js:92`).

## 8. What is next: Phase 5
Phase 4 is finished; do not re-plan it. A fresh Phase 5 session starts from `phase4-summary.md` (section 6: what Phase 5 must keep stable; section 5: known gaps) and `architecture-decisions.md`. Open points for the start of Phase 5:
- **P3-A revisit is due** (its trigger: the start of Phase 5, or a full run past about 25 min; the last run took 23.7 min).
- **Freeze the Phase 4 test files at a new baseline, at `ea2c20b` or later** (so the SRC-D1 paths are in it), as Phase 3 did with `d651e63`; then empty the Phase 3 allow-list, including the SRC-D1 path-only entries. A Phase 5 decision.
- **Measure before/after only with paired runs in one session** (lesson from 4e, `phase4-plan.md` 5.1).
- **Phase 5 adds `src/application/`** and merges the three import-rule tests (`architecture.test.js`, `domain-boundary.test.js`, `layer-rules.test.js`) into one file (SRC-D1 and P4-D7a "Revisit when").
- **Input for Phase 5:** `phase4-summary.md`, `architecture-decisions.md` (including SRC-D1) and this file.

## 9. Not Phase 4 work (unless the architect says so)
TLS and our own Google OAuth client before go-live; open risk P2-E8 (WorkOS-side deletions reach our sessions only through the README runbook); `scripts/workos-hash.js` and the historical hash-import staging check are kept until the architect decides; the known Phase 3 gaps in `phase3-summary.md` section 5 (the runner gap is now handled by P4-D7d 7d-5).

## 10. What 4e did
- **Write p95, paired** (one session, alternating A/B, three each; A = `007fa97`, B = `a8518d7`): 100/s 7.6 -> 9.3 ms (1.22x), 400/s 6.6 -> 10.5 ms (1.59x). Under P4-D5's "roughly doubles" trigger; accepted by the architect (2026-11-20). Details and the method lesson in `phase4-plan.md` 5.1.
- **Count floors raised** to unit 134, docs 2, api 99, load 3, stack 38.
- **Final full run** (`DEPLOY_SOURCE=worktree npm test`, exit 0): unit 0.6 s, docs 0.1 s, api 71.4 s, load 350.0 s, stack 981.3 s; about 1423 s (23.7 min).
- **As-built diagram** checked against the code at `a8518d7`, rendered with Mermaid 10.9.1 (34 nodes, 45 edges), approved 2026-11-20.
- **Mutation checks:** 116 over Phase 4 (4a 37, 4b 33, 4c 17, 4d 29), listed in `phase4-summary.md` section 4. 4e changed no running code, so it added none.
- **`phase4-summary.md`** written after the diagram approval (Sequential Pipeline).

## 11. Side tasks after Phase 4
- **UI look and design standards (`6057899`, UI-D1 to UI-D4):** one shared stylesheet `public/app.css` with design tokens, linked by every page, and the rules in `design-standards.md`; visual only (no route, API call, client rule or banner meaning changed), plus a save-status text in `doc.html`, error/success styling of `#message`, input labels, and the guard test `tests/unit/ui-standards.test.js`.
- **Source tree grouped by layer (`ea2c20b`, SRC-D1, amends P3-D6):**
  - New `src/` layout: `src/domain/` (unchanged), `src/infrastructure/` (`ports/`, `adapters/`, `errors.js`, `log.js`), `src/web/` (`app.js`, `http/`, `realtime/`, `ids.js`); the Platform layer stays as the root deploy folders; `server.js`, `public/`, `tests/` and the docs stay at the root.
  - New `tests/unit/layer-rules.test.js`: `src/infrastructure/` imports nothing from `src/web/` or `src/domain/`.
  - 13 Phase 3 tests changed paths only, each with an allow-list entry in `phase3-tests-unchanged.test.js`; no frozen Phase 1-2 file changed.
  - 6 mutation checks, all caught.
  - Full suite (`DEPLOY_SOURCE=worktree npm test`, exit 0): 288 tests in about 1419 s (23.7 min): unit 0.7 s, docs 0.1 s, api 72.1 s, load 348.8 s, stack 975.3 s.
  - The clean-checkout and clone-mode deploy tests pass on `ea2c20b`.
  - On purpose: 5 Phase 3 test files still name the old paths in comments (editing them would need allow-list entries).
