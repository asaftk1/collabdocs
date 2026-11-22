# Phase 5 handoff (input for the implementation session)

Written 2026-11-22, at the end of the Phase 5 PLAN session. Phase 5 = the application layer (use cases, DTOs, one error mapping, consuming the domain events). **The plan is approved and committed (`761d394`); no sub-phase has started; 5a is next.** Where this file and the records differ, `architecture-decisions.md` (Phase 5 section) and `phase5-plan.md` win.

Working rules: `HowToWork.md` (read in full first; it is not committed). Git base: branch `CollabDoc`, latest commit `761d394` (Phase 5 plan), not pushed. Before it: `91fe0fd` (DEL-1 side task, the frozen baseline of P5-D6), `846a594`, `ea2c20b` (SRC-D1), `6057899` (UI look), Phase 4 `6bbefd6`.

## 1. Where everything is (read in this order)
1. **`architecture-decisions.md`, section `# Phase 5: Application layer ...`**: the Phase 5 requirements (FR1-FR5, NFR1-NFR3, AC1-AC6) and the seven final decisions P5-D1 to P5-D7 in the 5-field format, plus the P5-D1 amendment (U14 throws, the join handler maps). The as-built cumulative diagram is at the top of the file (Phase 4 state).
2. **`phase5-plan.md`**: section 2 the audit of every handler (H1-H13, S1-S4, A1-A4, O1-O3) with the facts D4 relies on; section 3 the three perspectives and the facts checked in the code; section 10 the approved target diagram; **section 11 the sub-phases, the AC -> test table and the planned mutation checks**.
3. `phase4-summary.md`: section 6 (what must stay stable: shapes, routes, status order, error bodies, sockets, client rules, identity, layering), section 5 (known gaps), section 7 (how to run the tests).
4. The code: `server.js`, `src/web/` (handlers that still orchestrate), `src/domain/`, `src/infrastructure/`, `tests/` (`fakes/test-app.js`, `unit/phase3-tests-unchanged.test.js`, `unit/architecture.test.js`, `unit/domain-boundary.test.js`, `unit/layer-rules.test.js`).

## 2. Sub-phase order and state
| | Scope | State |
|---|---|---|
| **5a** | P5-D6 guard `tests/unit/phase4-tests-unchanged.test.js` at `91fe0fd` (replaces `phase3-tests-unchanged.test.js`; deleted / modified / floors entries; 5 mutation checks); merged `tests/unit/layers.test.js` (P5-D5: the 9 old checks plus 3 new rules; delete the three old files); **golden `JSON.stringify` tests for the six shapes and the two new key pins, seen passing against the current Phase 4 code before anything moves** (P5-D2). No running code changes | **next** |
| **5b** | `src/application/` (L2: `documents.js`, `sharing.js`, `revisions.js`, `mappers.js`, `errors.js`, `dispatcher.js`) with use-case unit tests on the in-memory fakes; phantom, AC2, NFR2 and AC5 tests. Not wired yet | not started |
| **5c** | HTTP wiring (W1: `createApplication` in `server.js`, `tests/fakes/test-app.js`, `tests/unit/public-collision.test.js`); thin routes; the error mapper's application table and `saveConflict` (M1); AuthService in `src/infrastructure/auth-service.js`; effect-error test; AC1 route-shape test; AC4 table test | not started |
| **5d** | `src/application/realtime.js` (U14, U15); thin `src/web/realtime/handlers.js` with the socket mapping; the timer runs the session sweep then U15; socket mapping test | not started |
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
- While working: `npm run test:unit` (about 1 s), the api group, and only the stack tests the change touches.
- At the end of each sub-phase: the full `DEPLOY_SOURCE=worktree npm test`, with the time per group. While it runs, prepare the next short plan.
- Only on the isolated test stacks, never on the dev stack. Clean up an interrupted run only with `docker compose -p <test project> down` (no `pkill`).
- Before starting a full run, check that no other session is already running one (two runs collide on the test stacks).
- Compare performance only with same-session paired runs (the Phase 4 lesson).
- When piping `node --test`, use `--test-reporter=spec` (piped output is TAP otherwise).

## 5. Baseline numbers
- **Count floors** (`tests/test-counts.json`): unit 150, docs 2, api 99, load 3, stack 38.
- **Last full run** (`DEPLOY_SOURCE=worktree npm test`, DEL-1, 2026-11-22, exit 0): unit 0.7 s, docs 0.1 s, api 71.7 s, load 348.9 s, stack 989.5 s; about 1411 s (23.5 min). P5-D7 trigger: a full run past 30 min, the stack group past 20 min, or Phase 6.
- **Write p95 (Phase 4, paired, end of 4e):** 100 writes/s 9.3 ms, 400 writes/s 10.5 ms (as-built Phase 4 code). The Phase 5 comparison is re-measured in one session against `91fe0fd` (P5-D4).
- Test stack sweep 2 s; production 60 s.

## 6. Carried risks
- **Characterization order (P5-D2):** the golden tests and the two key pins must pass against the Phase 4 code in 5a; written later, they would only pin the new output.
- **W1 touches `tests/fakes/test-app.js`**, which every unit handler test uses: a mistake there shows up as many failures at once.
- **Deliberate behaviour change (P5-D4):** an effect error after a committed write answers 200 (today 503). It needs its own test and mutation check; nothing else may change observable behaviour (AC6).
- **No phantom events:** pull events only after the write resolved; for `changeAccess`, keep the aggregate from `decide` in an outer variable (decide runs once, synchronously, in both implementations).
- **The scans see literal `require` calls only;** the guards need git history (a shallow clone fails with a clear message).
- **Verify agent claims against the code:** in the plan, two of three perspectives were wrong about H9 (`leave` never returns false).
- **10x scale cannot be measured on this machine** (carried from Phase 4).
- **Rendering diagrams:** never start a preview server on the project folder (it holds `.env`); `.claude/launch.json` in the project belongs to another session. Render from the scratchpad (a browser tab on the jsdelivr CDN with Mermaid 10.9.1 worked).

## 7. Not Phase 5 work (unless the architect says so)
CQRS, event sourcing and microservices (Phase 6, analysis only); the rate-limiting / CORS middleware deferred in Phase 3; a `level` field on `GET /api/docs` (DEL-1's revisit trigger, P5-D2 option D); an error envelope with `code` / `requestId` (P5-D3 option D); an outbox (P5-D4); TLS and our own Google OAuth client before go-live; open risk P2-E8; `scripts/workos-hash.js` and the historical staging check; the known gaps in `phase4-summary.md` section 5.
