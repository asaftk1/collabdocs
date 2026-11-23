# Phase 5 handoff (input for the implementation session)

Written 2026-11-22, at the end of the Phase 5 PLAN session. Phase 5 = the application layer (use cases, DTOs, one error mapping, consuming the domain events). **The plan is approved and committed (`761d394`); 5a is committed (`3113e16`); 5b is committed (`e554fdf`); 5c is built and tested (not yet committed); 5d is next.** Where this file and the records differ, `architecture-decisions.md` (Phase 5 section) and `phase5-plan.md` win.

Working rules: `HowToWork.md` (read in full first; it is not committed). Git base: branch `CollabDoc`, latest commit `761d394` (Phase 5 plan), not pushed. Before it: `91fe0fd` (DEL-1 side task, the frozen baseline of P5-D6), `846a594`, `ea2c20b` (SRC-D1), `6057899` (UI look), Phase 4 `6bbefd6`.

## 1. Where everything is (read in this order)
1. **`architecture-decisions.md`, section `# Phase 5: Application layer ...`**: the Phase 5 requirements (FR1-FR5, NFR1-NFR3, AC1-AC6) and the seven final decisions P5-D1 to P5-D7 in the 5-field format, plus the P5-D1 amendment (U14 throws, the join handler maps). The as-built cumulative diagram is at the top of the file (Phase 4 state).
2. **`phase5-plan.md`**: section 2 the audit of every handler (H1-H13, S1-S4, A1-A4, O1-O3) with the facts D4 relies on; section 3 the three perspectives and the facts checked in the code; section 10 the approved target diagram; **section 11 the sub-phases, the AC -> test table and the planned mutation checks**.
3. `phase4-summary.md`: section 6 (what must stay stable: shapes, routes, status order, error bodies, sockets, client rules, identity, layering), section 5 (known gaps), section 7 (how to run the tests).
4. The code: `server.js`, `src/web/` (handlers that still orchestrate), `src/domain/`, `src/infrastructure/`, `tests/` (`fakes/test-app.js`, `unit/phase4-tests-unchanged.test.js` (the guard), `unit/layers.test.js` (all layer rules), `unit/golden-shapes.test.js` and `unit/key-pins.test.js` (the 5a characterization, hash-pinned)).

## 2. Sub-phase order and state
| | Scope | State |
|---|---|---|
| **5a** | P5-D6 guard `tests/unit/phase4-tests-unchanged.test.js` at `91fe0fd` (replaces `phase3-tests-unchanged.test.js`; deleted / modified / floors entries; 5 mutation checks); merged `tests/unit/layers.test.js` (P5-D5: the 9 old checks plus 3 new rules; delete the three old files); **golden `JSON.stringify` tests for the six shapes and the two new key pins, seen passing against the current Phase 4 code before anything moves** (P5-D2). No running code changes. Committed `3113e16`; after the commit the clean-checkout and clone-mode deploy tests passed. **As built:** the guard has 6 checks (the P5-D6 amendment adds `pinned`: the two characterization files by sha256); `layers.test.js` has 12 checks, the web rule with a ratchet list of the 4 domain imports `src/web/` still has (P5-D5 amendment); 6 golden tests and 2 key pins (in-memory test app, fake clock); 19 mutation checks, all caught. **P5-D5 mutation check 11 moved to 5d** | done (`3113e16`) |
| **5b** | `src/application/` (L2: `documents.js`, `sharing.js`, `revisions.js`, `mappers.js`, `errors.js`, `dispatcher.js`) with use-case unit tests on the in-memory fakes; phantom, AC2, NFR2 and AC5 tests. Not wired yet. **During 5b the mappers exist twice** (inline in `src/web/http/routes/docs.js` and in `src/application/mappers.js`) until 5c removes the old copy; the golden tests guard the old one, the mapper tests the new one. **As built:** the six files; use cases are factories (`saveDocument({ documents, now, dispatch })` -> `async (input) => dto`); `documents.js` also exports the shared steps `loadDocument`, `afterLostWrite`, `staleToConflict`, `plainRows`; U4 and U13 throw `ApplicationError('conflict')` on both stale paths (U13 without `shared`); U10 lower-cases the target id; the dispatcher logs a failed effect with `log.error` (no metric kind; whether it should count in `app_errors_total` is for the architect in 5c, with the effect-error test). In 5c `createApplication` passes on only the use cases and the dispatcher, not the shared steps `documents.js` exports. Tests: `tests/helpers/application.js` and five `tests/unit/application-*.test.js` files (42 tests, two added after the reviewer); 15 mutation checks, all caught. Committed `e554fdf`; after the commit the clean-checkout and clone-mode deploy tests passed | done (`e554fdf`) |
| **5c** | HTTP wiring (W1: `createApplication` in `server.js`, `tests/fakes/test-app.js`, `tests/unit/public-collision.test.js`); thin routes (delete the `routes/docs.js` entries of the web-rule ratchet in `layers.test.js` when their imports go); the error mapper's application table and `saveConflict` (M1); AuthService in `src/infrastructure/auth-service.js`; effect-error test; AC1 route-shape test; AC4 table test **As built:** `src/application/index.js` (`createApplication`, amendment A1); `src/infrastructure/auth-service.js` (`startLogin`, `completeLogin` which also creates the session row, `logout`, `me`; amendment C1); thin `routes/docs.js` and `routes/auth.js` (one call each; the old inline mappers are gone); `route()` passes `ApplicationError` (amendment B1) and the mapper's application table sets `saveConflict` (M1); the dispatcher counts a failed effect as `unhandled` (P5-D4 amendment); `createApp(deps)` takes `application` and `auth`, no repository for the routes; the two `routes/docs.js` ratchet entries removed. New tests: `route-shape`, `error-table`, `effect-error` (10 tests; the login 500 test added after the reviewer, who found the login route had moved into `route()`); 11 mutation checks, all caught. Prior test files changed: only the two allow-listed ones (`test-app.js`, `public-collision.test.js`) | built, not committed |
| **5d** | `src/application/realtime.js` (U14, U15); thin `src/web/realtime/handlers.js` with the socket mapping; the timer runs the session sweep then U15; socket mapping test; delete the `realtime/handlers.js` ratchet entries (**the ratchet list ends empty**); the layers self-check starts requiring `src/application/` files, and **P5-D5 mutation check 11 runs here** (an empty `src/application/` fails the self-check; moved from 5a) | not started |
| **5e** | Final full run; paired write p95 (A = `91fe0fd`, B = Phase 5, 3 + 3 alternating, 100 and 400 writes/s); floors raised; as-built diagram for approval; then `phase5-summary.md` | not started |

## 3. Procedure for every sub-phase
1. Short plan for the sub-phase (files, tests, any prior test touched and why) -> architect approves.
2. Implement and test. Every AC test and every risky behaviour gets a **mutation check** (break the code, see the test fail, restore).
3. **Fresh reviewer:** an independent agent gets only the code and the decision records.
4. Test runs: see section 4.
5. Report: decisions needing approval first, then mutation checks, the reviewer's findings, the full-run result with times per group, `git status` and `git diff --cached --stat`. Stage by explicit path only (`-f` where needed); never stage `.env`, `backups/`, `HowToWork.md`, `phases0-1-study-guide.md`, `.vscode/`; check the staged diff for secrets and personal email. **Commit only when told.**
6. After the commit: run `tests/stack/clean-checkout.test.js` and `tests/stack/deploy.test.js` (clone mode) and report.
7. Update this file (section 2 state, section 5 numbers) after each sub-phase, in the same commit.

A contract or interface change beyond the records, or a change to a prior test file outside the P5-D6 allow-list, comes to the architect as its own decision first.

## 4. Test-run rule
Changed by the architect on 2026-11-22, effective from the 5b commit:
- **Full run only when the sub-phase changes code the server actually runs** (wiring, handlers, adapters, `server.js`, `public/`, config): 5c, 5d, 5e. It runs once, at the end of the sub-phase: the full `DEPLOY_SOURCE=worktree npm test`, with the time per group, in the background while the next short plan is prepared.
- **A sub-phase that changes only tests, unwired code or documents** (5b): `npm run test:unit` and `npm run test:docs` before the commit; the clean-checkout and clone-mode deploy tests after it. The report says that the full run was skipped and why.
- In 5c and 5d, while working: `npm run test:unit` (about 1 s), the api group, and only the stack tests the change touches.
- Only on the isolated test stacks, never on the dev stack. Clean up an interrupted run only with `docker compose -p <test project> down` (no `pkill`).
- Before starting a full run, check that no other session is already running one (two runs collide on the test stacks).
- Compare performance only with same-session paired runs (the Phase 4 lesson).
- When piping `node --test`, use `--test-reporter=spec` (piped output is TAP otherwise).

## 5. Baseline numbers
- **Count floors** (`tests/test-counts.json`): unit 216 (raised in 5c to the 5c count; 206 in 5b; 164 in 5a after the reviewer's finding 1, so a missing `layers.test.js` or guard fails the count), docs 2, api 99, load 3, stack 38.
- **5c full run** (`DEPLOY_SOURCE=worktree npm test`, 2026-11-22, exit 0; before the login-route fix, unit then 215): unit 1.0 s, docs 0.1 s, api 70.4 s, load 348.8 s, stack 970.5 s; about 1391 s (23.2 min). After the fix: unit 216/216, and the api group plus `tests/stack/auth.test.js` again, 103/103.
- **5b full run** (`DEPLOY_SOURCE=worktree npm test`, 2026-11-22, exit 0; before the two reviewer tests, unit then 204): unit 0.7 s, docs 0.1 s, api 72.3 s, load 351.3 s, stack 978.6 s; about 1403 s (23.4 min) of test time.
- **5a full run** (`DEPLOY_SOURCE=worktree npm test`, 2026-11-22, exit 0): unit 164 tests 0.7 s, docs 0.1 s, api 70.2 s, load 349.6 s, stack 956.2 s; about 1377 s (23 min) of test time.
- **Last full run** (`DEPLOY_SOURCE=worktree npm test`, DEL-1, 2026-11-22, exit 0): unit 0.7 s, docs 0.1 s, api 71.7 s, load 348.9 s, stack 989.5 s; about 1411 s (23.5 min). P5-D7 trigger: a full run past 30 min, the stack group past 20 min, or Phase 6.
- **Write p95 (Phase 4, paired, end of 4e):** 100 writes/s 9.3 ms, 400 writes/s 10.5 ms (as-built Phase 4 code). The Phase 5 comparison is re-measured in one session against `91fe0fd` (P5-D4).
- Test stack sweep 2 s; production 60 s.

## 6. Carried risks
- **Characterization order (P5-D2):** the golden tests and the two key pins must pass against the Phase 4 code in 5a; written later, they would only pin the new output.
- **W1 touches `tests/fakes/test-app.js`**, which every unit handler test uses: a mistake there shows up as many failures at once. Change only the wiring there: the hash-pinned golden tests depend on its fake clock start (`2026-01-01T00:00:00.000Z`) and its `user${n}@example.test` naming.
- **Deliberate behaviour change (P5-D4):** an effect error after a committed write answers 200 (today 503). It needs its own test and mutation check; nothing else may change observable behaviour (AC6).
- **No phantom events:** pull events only after the write resolved; for `changeAccess`, keep the aggregate from `decide` in an outer variable (decide runs once, synchronously, in both implementations).
- **The scans see literal `require` calls only;** the guards need git history (a shallow clone fails with a clear message).
- **Verify agent claims against the code:** in the plan, two of three perspectives were wrong about H9 (`leave` never returns false).
- **10x scale cannot be measured on this machine** (carried from Phase 4).
- **Rendering diagrams:** never start a preview server on the project folder (it holds `.env`); `.claude/launch.json` in the project belongs to another session. Render from the scratchpad (a browser tab on the jsdelivr CDN with Mermaid 10.9.1 worked).

## 7. Not Phase 5 work (unless the architect says so)
CQRS, event sourcing and microservices (Phase 6, analysis only); the rate-limiting / CORS middleware deferred in Phase 3; a `level` field on `GET /api/docs` (DEL-1's revisit trigger, P5-D2 option D); an error envelope with `code` / `requestId` (P5-D3 option D); an outbox (P5-D4); TLS and our own Google OAuth client before go-live; open risk P2-E8; `scripts/workos-hash.js` and the historical staging check; the known gaps in `phase4-summary.md` section 5.
