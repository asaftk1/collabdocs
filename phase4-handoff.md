# Phase 4 handoff (input for the implementation session)

Written 2026-11-19, at the end of the Phase 4 PLAN session. Phase 4 = the domain layer (business rules in pure domain objects, sharing, revision history, domain events). **The plan is approved; no Phase 4 code exists yet.** The next step is sub-phase **4a**.

Working rules: `HowToWork.md` (read in full first; it is not committed). Git base: branch `CollabDoc`, last commit `d651e63` (Phase 3e), plus the Phase 4 plan documents once the architect has them committed.

## 1. Where everything is (read in this order)
1. **`architecture-decisions.md`, Phase 4 section** (`# Phase 4: Domain layer ...`): the ten final decisions P4-D1 to P4-D7d in the 5-field format. P4-D4 4c and P4-D7c carry dated amendment notes (from P4-D7d 7d-6, 7d-7). These records are the source of truth; where this file and a record differ, the record wins.
2. **`phase4-plan.md`**: section 6 the approved target diagram (Mermaid, red = new, red dashed = changed); section 7 the test plan (AC -> test file -> mutation check); section 8 the sub-phases 4a-4e; sections 4b-4j the carry-over notes per decision; section 5 the baseline timing; section 2 the facts checked in the code.
3. `phase3-summary.md` section 6 (what must stay stable) and section 5 (known gaps), for the Phase 3 baseline.

## 2. Sub-phase order (dependency order, one at a time)
| | Scope | Decisions | ACs |
|---|---|---|---|
| **4a** | `src/domain/` (6 files: `document.js`, `access-level.js`, `title.js`, `revision.js`, `events.js`, `errors.js`); domain unit tests; `tests/unit/domain-boundary.test.js`; `tests/unit/phase3-tests-unchanged.test.js` (allow-list + skip/todo/only check); count floors in `tests/run.js` + `tests/test-counts.json`. No wiring. | D1-D6, D7a, D7d 7d-3, 7d-5 | AC1, AC2 (domain), AC6 |
| **4b** | migration 005; `src/ports/storage.js`; `postgres.js` (load, one-statement CTE save, `changeAccess` with `FOR UPDATE`, `listForUser`, revisions, `findByEmail`, `create`, `delete`, `listAccess`, pool 20, `db_pool_waiting`); in-memory fake; contract tests; `scripts/wipe-data.sh`; README runbook and pool formula | D7b, D5 5c | AC2 (database) |
| **4c** | handlers call the domain; `route()` and the error mapper for `DomainError`; new routes; 403 / domain-rule 400 / invariant 500; `doc_save_conflicts_total`; nginx share rate limit | D3, D4, D7c 7c-1 to 7c-5, 7c-9 | AC3, AC5 |
| **4d** | join and edit via the domain; `disconnectFromDoc` (port, Socket.IO, fan-out, in-memory); sweep access re-check; restore `saved` with `restored: true`; `doc.html` R6b, R7-R9; `share.html`, `history.html` | D5 socket path, D7c 7c-6 to 7c-8, D7d 7d-6, 7d-7 | AC4 |
| **4e** | full run and per-group timing; write p95 before/after; mutation-check list; raise the floors; as-built diagram for approval; then `phase4-summary.md` (Sequential Pipeline: diagram approved first) | all | AC7 |

## 3. Procedure for every sub-phase
1. Short plan for the sub-phase (files, tests, Phase 3 test mapping) -> architect approves.
2. Implement and test. Every AC test and every risky behaviour gets a **mutation check** (break on purpose, confirm the test fails, restore).
3. **Fresh reviewer:** an independent agent gets only the code and the decision records (not my conclusions) and checks the diff against them.
4. **Full run:** 4a: `npm run test:unit` while working, one full `DEPLOY_SOURCE=worktree npm test` at the end. **4b, 4c, 4d, 4e: the full `DEPLOY_SOURCE=worktree npm test` at the end of each** (architect's change). Report time per group.
5. Report to the architect: results, the old-claim -> new-test mapping for every changed Phase 3 test, the diff, `git status` and `git diff --cached --stat`. Stage by explicit path only (`-f` where needed); never stage `.env`, `backups/`, `HowToWork.md`, `phases0-1-study-guide.md`, `.vscode/`; check the staged diff for secrets and personal email. **Commit only when told.**
6. After the commit: run the clean-checkout test and the clone-mode deploy test again (they read the committed state) and report.

Contract or interface changes beyond what the records say, and any change to a frozen test file (Phase 1-2 folders, guarded against `296990d`), come to the architect as their own decision first.

## 4. Carried risks
- **The one-statement CTE save is unproven on this schema** (P4-D7b 7b-4). 4b proves first: a 409 leaves no revision, the replaced text comes in as a parameter, `RETURNING` gives the new values.
- **"No frozen test file must change" is a prediction** from reading the tests (P4-D7d). Known pins: `crud.test.js` exact document and list keys; `observability.test.js:87-89` exact `/metrics` JSON keys; `ui-realtime.test.js` (d) R6 ignores an unknown hash, (e) no GET while dirty across a client reconnect; `realtime.test.js:72` exact PUT `saved` payload; join ack exactly `{ ok: true }`. Checked by the full run from the end of 4a on.
- **10x cannot be measured on this machine** (pool sizing, extra reads per PUT, sweep lookup size): the figures in P4-D5 and P4-D7b are estimates (about 2 ms per query assumed).
- **Full-run time**: the new stack tests likely push `npm test` past 20 minutes; when it does, bring **P3-A** back to the architect with the per-group table (section 5).

## 5. Baseline numbers (start of Phase 4, `d651e63`)
Full `npm test`, all passed, **1185 s (19.75 min)**:

| Group | Tests (= count floors) | Time |
|---|---|---|
| unit | 77 | 0.5 s |
| docs | 2 | 0.1 s |
| test stack up | - | about 14 s |
| api | 89 | 11.7 s |
| load | 3 | 348 s |
| stack | 30 | 804 s |
| teardown | - | 6 s |

- Slowest stack tests: Postgres stopped / `HighErrorRate` 126 s, nginx login rate limit 72 s, `ReplicaDown` 38 s, hung replica 37 s, clean checkout 34 s.
- **Write p95** (frozen load test): 6.1 ms first 10 s, 7.2 ms last 10 s (limit 200 ms). P4-D5 Revisit when: roughly doubles -> 5b-2.
- **Count floors** for `tests/test-counts.json` (P4-D7d 7d-5): unit 77, docs 2, api 89, load 3, stack 30; they only rise (raised at the end of 4e).
- Dev database (read-only count, 2026-11-19): 1 document, no title over 200.
- Test stack: the session sweep runs every 2 s (`tests/helpers/compose.js:34`); production 60 s (`server.js:26`, scheduled at `server.js:92`).

## 6. What is next: 4a
Start with the 4a short plan for the architect: the six domain files and their public methods (from P4-D2, P4-D3, P4-D4, P4-D6), the domain unit test files, the two guards (allow-list content: `tests/contract/documents.contract.js`, `tests/unit/handlers-docs.test.js`, `tests/unit/realtime-handlers.test.js`, `tests/fakes/memory-storage.js`, `tests/fakes/memory-realtime.js`, `tests/run.js`, each with its reason), and the floors change in `tests/run.js`. Points to settle in that plan, inside the decisions already made: the exact `DomainError` codes (the P4-D7c 7c-3 table), the title trim set as one constant (P4-D7b), and the P4-D4 2b constants (10 minutes, 1 minute).

## 7. Not Phase 4 work (unless the architect says so)
TLS and our own Google OAuth client before go-live; open risk P2-E8 (WorkOS-side deletions reach our sessions only through the README runbook); `scripts/workos-hash.js` and the historical hash-import staging check are kept until the architect decides; the known Phase 3 gaps in `phase3-summary.md` section 5 (the runner gap is now handled by P4-D7d 7d-5).
