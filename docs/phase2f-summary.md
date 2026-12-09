# Phase 2f summary (concurrent editing with Yjs; input for the next session)

Sources of truth: `architecture-decisions.md` (P2-F1, P2-F2, P2-F3 with their dated amendments 2f-2, 2f-4, 2f-4b, 2f-5, the 2f-6 fix note, the P5-D7 amendment, and the **approved as-built cumulative diagram** at the top of the file). Plan, option analysis, per-sub-phase records and the test plan: `phase2f-plan.md`. Together with `architecture-decisions.md` this file is the input for a fresh session. It keeps "proven by a test" and "assumed" apart. In this file `AC-Fn` are the Phase 2f criteria of `phase2f-plan.md` section 3.

**DRAFT marker.** Every Tradeoff and Revisit-when line of P2-F1, P2-F2, P2-F3 and the P5-D7 amendment stays DRAFT until the architect confirms they can explain it (see "Open: explain-back pending", section 6).

## 1. Requirements (Phase 2f)
Served: FR3 (live collaboration), NFR2 (edit-to-peer p95 under 500 ms), NFR4 (write load), P1-FR3 (no silent loss of typed text), the Phase 2 AC3 and AC5 (replaced by P2-F2).

| AC | Criterion (short) | Test | Status |
|---|---|---|---|
| AC-F1 | two clients, two replicas, same moment: identical text, nothing lost, no 409 | api co-edit tests, stack `co-edit-two-users` | proven |
| AC-F2 | edit-to-peer p95 < 500 ms, other replica and through nginx | `tests/load/collab-persist.test.js`, api latency test | proven (p95 5.0 ms at 100 updates/s) |
| AC-F3 | stored text is the projection; persisted within the debounce; survives restart | unit U16-U19, stack persist and restart tests | proven |
| AC-F4 | `PUT` keeps its contract and its 409; flush-then-replace; typing after the flush is not lost | api `concurrency`, `collab-put-serialize`, history tests, unit `collab-serialize` | proven; 2f-6 fix removed a 503 race |
| AC-F5 | rights: Viewer updates dropped; downgrade disconnects | unit, api, stack `access-live-phase4` | proven |
| AC-F6 | limits: 262,144 B update, 102,400 B text, `too_large` before apply | unit, api | proven |
| AC-F7 | unsent text survives tab close and crash; works without IndexedDB | unit (fake IndexedDB), real-browser smoke (real IndexedDB) | proven |
| AC-F8 | restore is a transaction on the live document; generic banner; stale restore 409 | api, stack, unit | **met with a deviation**: the banner is generic ("This document was restored from an earlier version."); "Restored by <user>" is **not met** (the `saved` event carries no user). Revisit when the `saved` contract is next reopened |
| AC-F9 | Redis carries binary; without Redis local editing continues | stack T-S1 | proven |
| AC-F10 | frozen-test guard green, floors held, `golden-shapes` and `key-pins` unchanged | `tests-frozen.test.js`, `tests/run.js` | proven (guard re-frozen at the 2f-6 commit) |
| AC-F11 | bundle checksum, budget 600 KB, Yjs version equals lockfile | unit T-U6 | proven (383,653 B) |
| AC-F12 | `yjs` only in `adapters/yjs.js`; engine wiring checked at startup | `layers.test.js`, unit | proven |
| AC-F13 | migration 006 on existing data | stack T-S3 | proven |
| AC-F14 | editor accessibility | static unit test, real-browser smoke (21 of 21 checks) | proven for Chrome; screen reader, IME, touch, Safari, Firefox are manual and **not run** |
| AC-F15 | honest save status | unit, api, stack T-S9 | proven |
| AC-F16 | replicas converge; no-change persist writes nothing; bounded retry; gap repaired | unit, stack T-S2, T-S5 | proven |
| AC-F17 | legacy seed and drift | unit, stack T-S8 | proven |
| AC-F18 | SIGTERM flushes | stack T-S7 | proven (the test can miss the flush path about 1% of the time and still pass) |
| AC-F19 | frozen document | unit | proven |
| AC-F20 | `too_large` keeps the text | unit, api | proven |
| AC-F21 | local copy lifecycle | unit | proven |
| AC-F22 | memory bounds | unit, api | proven by unit and api tests; the memory budget itself was **measured once** (2f-4) and is provisional |

Quality-attribute ranking is unchanged: Performance > Resilience > Scalability > Consistency > Maintainability.

## 2. What was decided
Full text in `architecture-decisions.md`.
- **P2-F1 Concurrent editing with Yjs (CRDT)** and its parts a-e, the amendments **2f-2** (storage port: `loadCollab`, `compact`; `load` unchanged), **2f-4** (server path, gateway, limits, alert), **2f-4b** (PUT cost accepted, NFR4 evidence moved to the socket path), **2f-5** (client, bundle, local copy, save-status rule, generic restore banner, `edit` event removed). Supersedes P2-D3b (conflict model and save cadence); ADR 0006 carries a superseded-in-part note.
- **P2-F2 Test-freeze exception for 2f:** one guard, one baseline, an allow-list; **re-frozen at the 2f-6 commit** (baseline = the last commit before it, empty allow-list).
- **P2-F3 Persist-tick cost and `ydoc` compaction:** compaction over 256 KB by compare-and-set; generation counter.
- **P5-D7 amendment:** fast set (unit, docs, api) per commit, full `npm test` at sub-phase and phase ends and before a commit that changes server code (option 3, architect).
- **2f-6 fix note (a bug fix of the approved design, not a decision):** concurrent PUT, restore and idle release on one replica could answer 503 instead of 409; one call per document at a time (`exclusive`); U4, U13, U19 and the reset branch of U18 use it.

## 3. Architecture (as built)
The approved as-built diagram is at the top of `architecture-decisions.md` (approved as drawn, including its four listed differences from the target). Server path: `src/application/collab.js` (steps, U16 sync, U17 update, U18 persist, U19 release, the per-document queue), `src/web/realtime/collab-loop.js` (1 s tick, idle release), `src/infrastructure/adapters/yjs.js` (the only `yjs` import), storage `loadCollab` and `compact`, migration 006 (`ydoc`, `generation`). Client: `public/vendor/editor.bundle.js` and the `doc.html` script (sync, updates, IndexedDB copy, banners, status rule).

## 4. Status
Phase 2f is built and verified. Commits: 2f-0 to 2f-5 as in the plan records, then `ab7af12` (2f-6 fix: PUT, restore and release serialized per document), `9347390` (2f-6 fix 2: U18 reset branch takes the queue; logout test advances the page's fake clock), then the 2f-6 commit (summary, guard re-freeze, diagram approval, ADR note). Branch `CollabDoc`, not pushed. Rollback tag `pre-2f` = `568bf96`.

### Measured
- **Edit-to-peer, socket path** (`tests/load/collab-persist.test.js`, tiny documents): 100 updates/s p95 5.0 ms, 3,321 of 3,321 acknowledged, 675 persists of about 100 B of `ydoc`, 0.7 MB WAL; 400 updates/s (asserted since 2f-4b) p95 2.4 ms, 13,240 updates, 1,357 persists of about 185 B, 1.15 MB WAL. The figures say nothing about fragmented, large documents.
- **PUT write p95, paired runs in one session** (A = `pre-2f` 568bf96, B = `9d4e874`, 2 + 2 alternating, the frozen `load.test.js`, 20 KB documents): 100 writes/s: A 52.6 (cold first run) and 10.3 ms, B 14.8 and 15.0 ms; 400 writes/s: A 12.2 and 12.1 ms, B 876.8 and 947 ms. **A regression at 400 PUTs/s, accepted by the architect (2f-4b):** cause not isolated (round trips versus bytes); revisit when a real API client depends on bulk PUTs. Not re-paired after the 2f-6 queue (the queue adds one promise per PUT; the final full run's load group is the check).
- **Full run** (`DEPLOY_SOURCE=worktree npm test`): see section 7 for the final run. Over the 30-minute P5-D7 trigger since 2f-5; covered by the architect's option 3.

### Proven by an automated test, assumed, not checked
- **Proven:** section 1; the 2f-6 race (unit interleaving tests for PUT, restore, U19, U18, each mutation-checked; api test 20 writers x 40 rounds, 760 conflicts, zero 503); the logout test (25 of 25 green runs after the test fix).
- **Assumed:** two replicas only (no 3+ replica run); the memory limits (`mem_limit` 2560m, 2048 MB heap) are provisional; Linux and Chrome only; real WorkOS not exercised; the in-memory queue is per replica, so replicas still race through the compare-and-set (correct, by design).
- **Not run:** the manual checklist of 2f-5 (screen reader announcements, IME composition, touch selection, Safari, Firefox, focus order of the top bar), once per phase.

## 5. Known gaps and open items
- **U5 DeleteDocument can drop a document under a PUT** (503 instead of 404). Never observed. Same class as the 2f-6 fix; not fixed. Revisit when: it is seen, or the next change to U5.
- **The two "gone" drops in the U18 persist tick** (the document no longer exists) are not queued. Same class, never seen.
- **`auth-service.js` logout closes the sockets before it deletes the session row.** In that window a reconnecting page can open a socket that stays open until the session sweep catches it. Phase 2 code, outside 2f; the order is to be reconsidered, with the architect's approval.
- **PUT at 400 writes/s regressed** (200-1,000 ms) and is report-only (2f-4b).
- **AC-F8 deviation:** generic restore banner.
- **No ADR file for P2-F1** yet (the log holds the decision; ADR 0006 carries the superseded note). To be written when the architect asks.
- **Tests with a known limit:** the SIGTERM test can miss its flush path about 1% of the time and still pass; the history tests must send PUT and restore to the replica that holds the typist's document (text typed in the last second exists only there, the D2 tradeoff).
- **The 2f test files created in 2f are frozen at the re-freeze commit**; a later change to them needs approval.

## 6. Open: explain-back pending
The architect has not yet explained back the following; until then their Tradeoff and Revisit-when lines stay **DRAFT** and nothing here is final:
- **P2-F1 parts b2, c and d.**
- **P2-F2** (the test-freeze exception).
- **The Tradeoff and Revisit-when of P2-F3** (compaction) **and of the P5-D7 amendment** (full-run trigger).

## 7. How to run the tests
```bash
npm ci
npm run test:unit                       # no infrastructure, a few seconds
DEPLOY_SOURCE=worktree npm test         # everything on isolated test stacks (about 31 minutes)
DEPLOY_SOURCE=worktree node tests/smoke/editor-smoke.js   # real Chrome, 21 checks (not in npm test)
node --test --test-concurrency=1 tests/stack/clean-checkout.test.js tests/stack/deploy.test.js   # after a commit
```
The test stack project `collabdocs-test` is shared: only one run at a time. Clean up only with `docker compose -p <test project> down`. New files need `git add -f` (the parent `.gitignore` starts with `*`), and the guard refuses an untracked test file. From a detached worktree the clean-checkout test and the two Postgres contract tests fail for environment reasons (clone of `HEAD`, no `node_modules` in the mounted directory); run them in the main tree.

Last full run: filled in at the end of 2f-6 (see the 2f-6 record in `phase2f-plan.md`).

## 8. What must stay stable
The `PUT` contract and its 409; the `saved { docId, version, hash }` event; the join ack; document and revision shapes; the storage port (`load` unchanged, `loadCollab`, `compact`); `yjs` only in `adapters/yjs.js`; the frozen files after the re-freeze; `golden-shapes` and `key-pins`; the limits (262,144 B update, 102,400 B text).
