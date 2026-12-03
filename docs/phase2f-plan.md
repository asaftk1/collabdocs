# Phase 2f plan: concurrent editing with a CRDT (Yjs)

**Status: APPROVED by the architect on 2026-12-01 (version 2, with the target diagram, after a three-reviewer vote); sub-phase 2f-0 started. The architect's stop rules: stop only for commits (show `git status` and `git diff --cached --stat`), for the planned decision points (S2 bundle size, S3 memory, the save-status timeout, the P5-D7 30-minute trigger), and for anything that changes an approved decision or a frozen test beyond P2-F2; batch the questions into one message per stop. Nothing in this plan is implemented, and nothing here is a decision until the architect approves it.** Decisions already made are in `architecture-decisions.md`: P2-F1 (parts a, b, b2, c, d, with the amendments of 2026-12-01) and P2-F2 (the test-freeze exception); P2-D3b is SUPERSEDED. This plan adds the sub-phases, the acceptance criteria, the test plan with the floor arithmetic, the open questions, and the target diagram.

Sub-phase 2f is added to Phase 2 the way 2e was. It has its own plan (this file), tests and summary (`phase2f-summary.md`, at the end). Phase 6 numbering is unchanged. The architect overrode the rule "do not re-plan or re-implement earlier phases" for 2f only.

**What changed since version 1.** Three independent read-only reviewers (storage and consistency, client and UX, testing and operations) reviewed version 1 without seeing each other. Their verdicts were: storage "do not approve as drafted" (3 blockers), client "approve with changes" (1 blocker), testing "approve with changes". The architect approved D1-D5, the PL-4 numbers, a changed PL-6, and all smaller amendments with two conditions (section 5b). The reviewers' reports are model output kept in the session, not in the repository; five of their factual claims were checked in the code and held.

## 1. Problem and requirements

- **Problem.** Phase 4 sharing gives a document several editors. Under P2-D3b two people typing at the same moment diverge: the second typist gets a 409 and merges by hand. That was P2-D3b's own "Revisit when" trigger.
- **Requirements it serves (names as in the log):** FR3 (live collaboration), NFR2 (edit-to-peer under 500 ms, p95), NFR4 (write load: the validated 400 writes/s at MVP peak, 4,000 at 10x), P1-FR3 (no silent loss of typed text), AC3 / AC5 of Phase 2 (real-time behaviour and conflict handling, whose tests are replaced by P2-F2).
- **Kept stable (must not change):** the document shape `{ id, title, content, version, createdAt, updatedAt }` and the list shape; routes C1-C15 and their status order; `PUT /api/docs/:id` with its version/409; the revision routes and their shapes; the join ack `{ ok: true }`; `saved { docId, version, hash }` (plus `restored: true`); server-initiated disconnects and the sweep; identity (WorkOS proves, our session authorizes); the layering rules of P5-D5; the two sha256-pinned files `golden-shapes.test.js` and `key-pins.test.js` (`ydoc` is never exposed).
- **What changes (approved):** the editor and its client rules (R1-R6 replaced; the R7-R9 behaviours are re-expressed); the socket events `edit` replaced by sync and update messages (with `edit` kept as an alias until 2f-5); storage gains `documents.ydoc` (migration 006); the new `CollabEngine` port and its `yjs` adapter; PUT and restore become flush-then-replace transactions; revisions stay text snapshots.

## 2. Decisions made (input, not re-opened)

| Id | What | Status |
|---|---|---|
| P2-D3b | Conflict model, cadence, payload | SUPERSEDED 2026-12-01 by P2-F1 (cadence, `saved`, PUT/409 kept) |
| P2-F1 a | Merged Yjs state saved debounced (about 1 s), `content` as the projection, `version` a persist counter, PUT kept; port `collab.js`; compare-and-set on `version` | Approved |
| P2-F1 a, D1 | Persist tick merges the stored state and broadcasts the diff to the local room; a server-side Redis subscription only if measurements show a need | Approved 2026-12-01 |
| P2-F1 a, D2 | PUT and restore flush first, then replace; the revision comes from the flushed text (folded into one write) | Approved 2026-12-01 |
| P2-F1 a, D3 | Deterministic seed with a fixed client id; "projection equals content" check on open; `saveContent` without `ydoc` clears it | Approved 2026-12-01 |
| P2-F1 b | Vendored CodeMirror 6 + `y-codemirror.next` bundle, checksum test; exception to rule 3 of `design-standards.md`; accessibility, budget and reproducibility amendments; PL-5 test split | Approved; the size is measured and reported |
| P2-F1 b2 | IndexedDB persistence in the same bundle; clearing rules | Approved; required test: unsynced text survives a tab close and syncs on return |
| P2-F1 b3 / PL-6 | "Saved" only when a covering `saved` event arrives after the persist | Changed and approved by the architect; the timeout is decided by the architect in 2f-5 |
| P2-F1 c | Rights as today; `MAX_TEXT` 102,400 B, update cap 262,144 B, pre-check; D4: `too_large` keeps the text with "Copy my text", discards the Yjs and IndexedDB copies, resyncs | Approved |
| P2-F1 d | Revisions as text snapshots; restore flushes first and is a transaction; "Restored by <user>" banner | Approved |
| P2-F2 | E2: one guard, baseline `2d8e5d7`, guard in its own first commit (amended at the 2f-0 stop, approved 2026-12-01); extra files listed; D5 (a startup check in `server.js` instead of a check in `createApplication`); floors | E2 and D5 approved; floor confirmation pending |
| Memory and alert | `mem_limit` 1536m, `--max-old-space-size=1152`, 64 MiB unpersisted cap (provisional until S3; above about 4 MiB per document the architect decides); `CollabPersistFailing` (4 rules) | Approved 2026-12-01 |
| PL-1, PL-2, PL-5, PL-7 | Persist timer in the web layer; required `collab` dependency; page glue inline and vm harness; esbuild | Approved |
| PL-4 | Evict 60 s after the last member left and the last persist succeeded, never while dirty; cap 500 open documents per replica | Approved 2026-12-01 |
| P6-D6 | Not reopened (dated note added) | Final |

## 3. Acceptance criteria of 2f (each has at least one automated test, section 7)

| AC | Criterion | Tests |
|---|---|---|
| AC-F1 | Two clients typing at the same moment, on different replicas, end with identical text, no text lost, no 409 (FR3, P1-FR3) | T-A2 (b), T-A2 n-way |
| AC-F2 | Edit-to-peer latency: 100 updates at a 100 ms cadence reach a peer on the other replica and through nginx with p95 < 500 ms, the same threshold as before (NFR2) | T-A5 |
| AC-F3 | The stored text is the projection of the merged state: an edit is persisted within the debounce; `content` equals the Yjs text; two replicas persisting the same document lose nothing (compare-and-set); a document survives a restart | T-A1 (persist), T-U4, T-S2, T-S3 |
| AC-F4 | `PUT /api/docs/:id` keeps its contract and its 409; a PUT is applied as a flush-then-replace transaction that live editors see; a PUT after live unpersisted typing loses nothing without a trace | T-A7, existing `concurrency`, `crud` |
| AC-F5 | Rights: a Viewer's updates are dropped; a downgraded or removed member is disconnected (as today); the join ack is unchanged | T-U2, T-A3, T-A6, existing stack `access-live-phase4` |
| AC-F6 | Limits: an update over 262,144 B, or one that would push the text over 102,400 B, is rejected with `too_large` before it is applied; nobody else is affected | T-U2, T-U3, T-A5, T-A7 |
| AC-F7 | Unsynced text survives a tab close and a crash and is synced on return; the page still works without IndexedDB | T-A1 (T-A4), T-A2 |
| AC-F8 | Restore is a transaction on the live document after a flush: other editors converge and see the generic restored banner, "This document was restored from an earlier version." (amended 2026-12-03: the `saved` event carries no user, so the original "Restored by <user>" is a recorded deviation, not met; Revisit when the `saved` contract is next reopened); a stale restore is still 409; `before_restore` holds the live text; revision shapes are unchanged | T-A3, T-A7, existing `revisions` (modified) |
| AC-F9 | Redis fan-out carries binary updates across replicas, and without Redis local editing continues | T-S1 (the early spike) |
| AC-F10 | The frozen-test guard (P2-F2) is green; no group's count is below its floor; `golden-shapes` and `key-pins` are unchanged | T-U1, `tests/run.js` floors |
| AC-F11 | The vendored bundle matches its checksum, stays within its budget (600 KB raw, confirmed after S2), its Yjs version equals the lockfile; its real size is measured and reported; `design-standards.md` records the exception | T-U6 |
| AC-F12 | Layering: `yjs` is imported only in `src/infrastructure/adapters/yjs.js`; `collab.js` imports nothing; the application and domain see only bytes; `server.js` exits at startup when the engine is not wired (`assertCollabEngine`) | `tests/unit/layers.test.js` (modified), T-U3 |
| AC-F13 | Migration 006 on existing data: a document with no `ydoc` opens from its text and keeps its content, version and revisions | T-S3, T-A7 |
| AC-F14 | **Accessibility of the editor:** accessible name, no Tab trap, focus ring from the tokens, no colour literal in the injected editor styles, line wrapping at 360 px, Viewer mode not editable with the "View only" badge | T-U7 (static), the browser smoke test (release gate) |
| AC-F15 | **Save status is honest:** "Saved" only for a `saved` event covering the page's own text; never stuck on "Saving..." (a timeout shows "Not saved"); offline shows "Offline: kept in this browser" | T-U5, T-S9 |
| AC-F16 | **Replicas converge:** the persist tick merges the stored state and broadcasts the diff to the local room; a persist with no change writes nothing and does not bump `version`; the compare-and-set retry is bounded and counted; a gap left by a Redis outage is repaired | T-U4, T-S2, T-S5 |
| AC-F17 | **Legacy seed and drift:** two replicas opening a document with no `ydoc` end with its text once; a stale `ydoc` (an old replica or a rollback wrote `content` only) is rebuilt from `content` on open | T-U3, T-U4, T-A7, T-S8 |
| AC-F18 | **Shutdown:** SIGTERM flushes every dirty document: edit, SIGTERM, restart, the text is present | T-U4, T-S7 |
| AC-F19 | **Frozen document:** a merge over `MAX_TEXT` freezes the document for editors, keeps the last persistable state and raises the metric | T-U4 |
| AC-F20 | **`too_large` keeps the text:** the user can copy the rejected text, the Yjs and IndexedDB copies are discarded, and the text does not come back after a reload | T-U5, T-A1 |
| AC-F21 | **Local copy lifecycle:** IndexedDB is cleared on logout, delete and "gone"; kept at a 401 for the same user only; a different user signing in deletes the previous user's copies and never syncs them; an open or quota error shows "Not kept in this browser" | T-U5 |
| AC-F22 | **Memory bounds:** eviction after 60 s idle, never while dirty, cap 500 open documents per replica (least recently used clean first), eviction on delete, a cap on dirty bytes; an update arriving during eviction is not lost | T-U4, T-A7 |

## 4. Out of scope ("do not yet")

Remote cursors and presence (Yjs awareness), rich text, comments, per-point-in-time restore of structure (option D2), an update log or event stream (option A2, P6-D6), a per-update rate limit beyond the size cap, dark mode, bulk share and delete, a `level` on `GET /api/docs`, TLS and our own Google client (carried from earlier phases). If something asked for conflicts with this list, it is flagged first.

## 5. Open questions and the three-reviewer vote

### 5a. The proposed defaults PL-1 to PL-7

| # | Question | Proposed default | Reviewers (storage / client / testing) | Status |
|---|---|---|---|---|
| PL-1 | Persist debounce timer location | The web-layer real-time handlers call U18, like the sweep | agree / agree / agree | **Approved** |
| PL-2 | Application API change | New use cases U16 Sync, U17 ApplyUpdate, U18 Persist and a required `collab` dependency | agree / agree / disagree (optional `collab`, or wrapper use cases) | **Approved as (a)**; the testing reviewer's concern is resolved by D5: a fake `collab` in `tests/helpers/application.js` |
| PL-3 | Who is `savedBy` for a persist | The member whose update this replica accepted most recently since the last persist; if that editor loses the right or disconnects before the persist, nothing changes, because the right is checked when the update arrives and not when the persist runs, so the text is still written and the revision still attributed to them | agree with caveats / (no objection) / agree | **Approved 2026-12-01.** Caveats recorded in P2-F1 a: text typed by two people in one window is attributed to one of them; the revision rows are recomputed on every compare-and-set retry; the 10-minute and 1-minute rules read the previous persist's saver |
| PL-4 | Eviction of open documents | 60 s idle, never while dirty, cap 500 per replica | agree / agree / agree (60 s and 500 are the testing reviewer's numbers) | **Approved with the numbers** |
| PL-5 | Testing the CodeMirror page | The glue inline in `doc.html`; vm harness with the real `yjs`, a fake editor and `fake-indexeddb`; a real-browser smoke test as a recorded release gate | agree / agree with conditions / agree with conditions | **Approved**, with the honest split in P2-F1 b: the vm run tests the glue, not the editor |
| PL-6 | What "Saved" means | Only when the `saved` event arrives after the persist and covers the page's text; "Not saved" after a timeout; an offline status | agree (b) / agree (b) with the covering rule / agree | **Changed by the architect to (b)**; the timeout (10 s proposed) is decided by the architect in 2f-5 |
| PL-7 | Bundler | esbuild, exact version, lockfile committed | agree / agree / agree | **Approved** |

### 5b. Where the three reviewers agreed and disagreed, and what the architect decided

- **Agreed by all three (now decisions):** `too_large` must not drop or loop the text (D4); "Saved" must never stick (PL-6 b and AC-F15); the legacy document seed must be deterministic (D3); the redis gap needs a repair mechanism (D1); a stale `ydoc` must be detected on open (D3); SIGTERM must flush (AC-F18); eviction must never drop a dirty document (PL-4).
- **Disagreement, resolved:** PL-2 (testing reviewer against a required `collab`) was resolved by D5 with two conditions recorded in P2-F2.
- **Blockers raised by one reviewer, now decisions:** replicas do not see each other's updates through the relay (D1, verified in `socketio.js`); PUT and restore versus unpersisted live text (D2).
- **The architect's conditions on the smaller amendments (all approved):** (1) if the measured full run passes 30 minutes, that is the P5-D7 trigger, and options are presented, not decided (section 7); (2) the container memory limits and the new alert rule are shown before they are applied (section 5c).

### 5c. Container memory limits (approved as provisional, 2026-12-01) and the persist-failure alert rule (approved, 2026-12-01); applied in 2f-4

**Memory.** Approved by the architect as **provisional**: `mem_limit: 1536m`, `--max-old-space-size=1152` and the 64 MiB unpersisted cap. The final numbers are set after spike S3; **if S3 shows documents above about 4 MiB in memory, the options are presented to the architect, not decided.** Nothing is changed in `docker-compose.yml` until 2f-4.

| Item | Value | Basis |
|---|---|---|
| Measured now | about 90 MiB per replica at idle (test stack, no clients); host 15.3 GiB; Node's default heap limit on this host 4,144 MB | measured on this machine; the host and the container limits of a real deployment differ |
| Assumed at MVP peak | +100 MiB for sockets and the connection pool; 500 open documents x 1 MiB typical = 500 MiB; +50 MiB for transient copies while persisting | assumptions; spike S3 measures them |
| Typical peak per replica | about 740 MiB | the sum |
| `mem_limit` per replica | **1536m** | about twice the typical peak; room for the failover case (one replica takes 400 documents) |
| `NODE_OPTIONS` | **`--max-old-space-size=1152`** | 75% of the limit; the remaining 384 MiB is for Buffers, native memory and the young generation |
| Dirty-bytes cap | **64 MiB** of unpersisted update bytes per replica | at 400 typists x 5 updates/s x about 30 B = 60 KB/s over both replicas, 30 KB/s per replica; with an assumed 5x structure overhead 64 MiB covers about 7 minutes of database outage; at the cap, new edits are refused as unavailable |
| Worst case | 500 fragmented 100 KB documents at 12-20 MB each is 6-10 GB and does not fit | the cap of 500 documents does not protect against this; if S3 shows documents above about 4 MiB in memory, the cap is lowered or a per-document state limit is added |
| Two replicas | 3 GiB of this host's 15.3 GiB | the production host size is unknown |

**Amendment after spike S3 (2026-12-01), approved by the architect as provisional until the 2f-4 load test:** open-`ydoc` memory budget **48 MiB** per replica (a document that would exceed it is not opened; the client sees "busy, retry"), the 500 open-document cap kept as a ceiling, `mem_limit` **2560m** and `--max-old-space-size=2048` per replica (these replace 1536m and 1152; the 64 MiB unpersisted cap is unchanged). Basis: heap is about 10 to 35 times the `ydoc` bytes, and 48 MiB x 35 = 1.68 GB fits the 2048 MB heap. **The production host size is unknown; these limits assume a host like the development machine (16 GB RAM):** two replicas at their ceilings (5.1 GB) plus about 1 GB for Postgres, Redis, nginx and monitoring (measured idle: about 170 MiB) come to about 6.1 GB. Limits are ceilings, not reservations (an idle replica uses 40 to 65 MiB). The CPU side (merge and encode per persist tick, the 1 MiB `ydoc` cap, compaction) is a separate open decision.


**Alert rule** (approved 2026-12-01, including the change to 4 rules in `monitoring.test.js`; added to `monitoring/rules.yml`, with a promtool case in `monitoring/rules.test.yml`; `tests/stack/monitoring.test.js` then asserts 4 rules, not 3). The metric `collab_persist_total{result}` (values `ok`, `unchanged`, `error`, `frozen`) is proposed with the other collab metrics.

```yaml
      # P2-F1 a: persisting collaborative documents keeps failing. Live editing continues in memory and
      # in the clients, but text newer than the last good persist is lost if the replica dies.
      - alert: CollabPersistFailing
        expr: sum by (instance) (increase(collab_persist_total{job="app", result=~"error|frozen"}[5m])) > 0
        for: 2m
        labels:
          severity: page
        annotations:
          summary: 'Persisting collaborative documents fails on {{ $labels.instance }}'
          description: 'Persist errors for over 2 minutes (database unavailable, a document frozen over the size limit, or repeated compare-and-set losses). Check /healthz, the app logs and db_pool_waiting.'
```

Detection time: one scrape (15 s) plus the 2 min `for`, about 2.25 min, the same style as NFR3's 5 min budget. Promtool cases: a series with `result="error"` increasing fires at 3 min; a series with only `result="ok"` never fires.

Other metric names, approved with the application API change when it is approved: `collab_updates_total{result}`, `collab_rejected_total{reason}`, `collab_persist_cas_retries_total`, `collab_open_docs`.

### 5d. Spike results (2f-1) and decision P2-F3: persist-tick cost and `ydoc` compaction (approved 2026-12-01; recorded in the log as P2-F3, Tradeoff and Revisit when DRAFT)

**Spike results (2026-12-01; real yjs 13.6.33, Node 22, one thread; scripts were run from the session scratchpad and are not in the repository).**

| Spike | Result |
|---|---|
| S1 (T-S1) | A Buffer broadcast on one replica reaches a client on the other byte for byte (4 B and 262,144 B), in both directions; committed as `tests/stack/redis-binary.test.js`; a wrong room fails both tests (mutation check) |
| S2 | One minified IIFE bundle (yjs, CodeMirror 6 state/view/commands, y-codemirror.next 0.3.6, y-indexeddb 9.0.12; esbuild 0.28.2): **383,629 B (374.6 KB), 122,997 B gzipped**; two builds are byte-identical; two real CodeMirror editors converge in headless Chrome. **Approved: 375 KB against the 600 KB budget.** IndexedDB in headless Chrome did not finish syncing within 2 s (inconclusive, not a failure); **gate: proven in S4 and in the real-browser smoke test before 2f-5 closes** |
| S3 | See the table below; heap is about 10 to 35 times the `ydoc` bytes; a realistic busy document (text 100 KB, two users in typing runs) has a `ydoc` of 239 KB (1.5 to 2.7 times the text) |
| S4 | The page code in a `vm` context with the real yjs and y-indexeddb on fake-indexeddb: a text typed into a local copy is restored by a new `Y.Doc` with the same key; another user's key is empty; `clearData` empties the copy; an applied remote update is seen by an observer (the fake editor). Part of the IndexedDB gate is met (the library under fake-indexeddb); the real-browser part is open. New devDependencies, exact versions: yjs 13.6.33, y-indexeddb 9.0.12, fake-indexeddb |

**Persist-tick cost (S3), D1 as designed (encode a snapshot, merge the stored state every tick):**

| Document | `ydoc` | encode | merge the stored state |
|---|---|---|---|
| typed, 100 KB text | 102 KB | 0.1 ms | 0.1 ms |
| realistic busy, 100 KB text | 239 KB | 3.7 ms | 12.6 ms |
| realistic busy, grown to 1 MiB (736,000 typed characters) | 1.09 MB | 27 ms | 104 ms |
| churned (adversarial: 5x as many edits as characters, all at random positions) | 5.1 MB | 235 ms | 1,429 ms |

- **D1 stands.** The other replica's engine never sees relayed updates, so with editors on both replicas the stored version changes every tick and the merge runs every tick. Merging only when the stored version changed saves work only when all editors of a document are on one replica; it is not part of this proposal.
- **Worst case at the 1 MiB cap with editors on both replicas:** about 131 ms per tick per replica per capped document (13% of the event loop); a churn-shaped 1 MiB document is about 3 times that (about 33%, a scaled estimate). Four realistic capped documents on one replica cost about 0.52 s per second, and three churn-shaped ones saturate the loop. If their ticks fire in one burst, the loop blocks for 0.5 s or more and p95 < 500 ms (NFR2) is at risk. Hence the stagger.
- **Growth in legitimate use:** about 1.4 bytes of `ydoc` per typed character, linear, for 1 or 2 editors and for texts of 20 KB and 50 KB. From 50 KB, 1 MiB is reached after about 710,000 typed characters: about 30 days at 24,000 characters/day (2 h of typing at about 40 words per minute) and about 10 days at 72,000 (5 characters per second, nonstop), for a document that gets all of that typing. Backspaces are not counted, a new browser session adds some overhead, and the model is synthetic. By the architect's rule (weeks means Z is part of 2f), compaction is part of 2f.

**Decision P2-F3 (one paper, memory and CPU together; approved, items 1 to 5, O1 and the floors; the three interface changes are approved in principle and shown when drafted).** Memory numbers are as in section 5c (approved provisional). New, for approval:

1. **Persist-tick stagger (approved in principle for every option).** Each open document's persist tick has its own phase (its first tick is offset by a hash of the document id modulo the interval), so ticks of different documents do not fire in one burst; the longest single block is one document's tick, at most about 131 ms for a realistic capped document.
2. **Compaction trigger.** A document whose `ydoc` is over **256 KB** is compacted at idle (never while anyone is connected, never live). **Hard backstop (approved): 1 MiB.** A document whose `ydoc` is over 1 MiB and could not be compacted is frozen for editors with the existing frozen rule, with the banner "too fragmented, copy the text to a new document", counted in `collab_frozen_total{reason}`.
3. **How compaction works.** A new integer column `generation` (migration 006, default 0). Compaction rebuilds the `ydoc` from the text with the deterministic seed (a fixed client id derived from the new generation, so the seed of generation g never collides with an earlier one), and writes it with one compare-and-set on `(version, generation)`: `UPDATE ... SET ydoc = $new, generation = generation + 1, version = version + 1 WHERE id = $id AND version = $seen AND generation = $g`. If any replica persisted in between, zero rows match and compaction is abandoned; **data safety never depends on knowing who is connected, only the number of banners does.**
4. **The sync message carries `generation`.** A client keeps the generation with its IndexedDB copy. A different generation on sync, or a persist rejected for a generation mismatch, makes the client discard its Yjs and IndexedDB copy and resync from the text (the D4 path). A replica that sees the mismatch at its next persist (compare-and-set fails) reopens the document from storage and tells its connected clients the same way.
5. **Offline clients.** A client returning with an old generation: if its local state holds no update the server has not acknowledged, it resyncs silently; otherwise its text stays in the editor, editing stops, and the banner says **"This document was compacted while you were offline. Your unsent text is kept here: copy it, then reload."** with "Copy my text". **Tradeoff, recorded:** unsent offline edits of a compacted document are not merged automatically; the user merges them by hand. Revisit when this banner shows up in use more than rarely (a counter `collab_generation_resync_total{kind}` measures it).

**The cross-replica "nobody is editing" condition: options and costs.**

| | O1 (recommended): cluster room check at eviction | O2: quiet window on the stored state, no room check | O3: O1 and O2 | O4: presence lease in Postgres |
|---|---|---|---|---|
| Condition | This replica evicts the document (its last member left 60 s ago, last persist succeeded), its `ydoc` is over 256 KB, and a cluster-wide count of sockets in the room (through the Redis adapter, `fetchSockets` over pub/sub) is 0 | A sweep every minute finds documents whose `ydoc` is over 256 KB and whose last persist was more than N minutes ago (N = 10) | Both | Each replica with members writes a heartbeat row per document every tick; compaction needs no fresh row of another replica |
| Cost | One new method on the realtime gateway port (a cluster-wide member count, null when unknown), its fake, its contract case; one adapter call per candidate document, only over 256 KB; about 1 request/response over Redis | A new indexed column or query (`octet_length(ydoc)`), a sweep timer, loading each candidate document; no Redis | Both costs | A new table, one write per open document per tick (also for idle viewers), cleanup of stale rows |
| Reliability | Counts everyone connected anywhere, including an idle tab on the other replica. If Redis is down or the reply times out, the count is unknown and compaction is skipped (fails closed). A document that always has someone connected never compacts and reaches the 1 MiB backstop | Knows nothing about connected idle tabs: a tab left open overnight on the other replica gets the banner when its user types | Strongest, most code | Works without Redis, adds writes |
| Banners | Only for offline returners (item 5) and a connected client the room check missed (a tiny race window, covered by the compare-and-set) | Also for idle connected tabs | Fewest | Few |

Recommendation: **O1.** The compare-and-set protects the data in every option; O1 is the cheapest condition that also avoids banners for connected users, with no new table and no sweep. Its weakness (a permanently occupied document) is exactly what the 1 MiB backstop and the freeze counter are for.

**Cost of Z in 2f (estimate, not measured).**
- **Product code:** about 250 to 350 lines (the compaction function in the engine and its seed rule, the `compact` compare-and-set on the storage port and both implementations, the eviction hook, the gateway member-count method, the persist-tick generation check and resync, the client generation handling and banner) and the migration column. That is about 4 extra steps spread over 2f-2 to 2f-5 (roughly 15% more than the rest of 2f); no new sub-phase.
- **Interface changes needing the architect's approval when drafted:** `compact` on the storage port; a cluster member count on the realtime gateway port; `generation` in the sync and persist messages. Each changes its contract file and both implementations.
- **Tests (estimate):** unit +14 (engine compaction and seed 4; storage contract cases 3, run in unit and in Docker; eviction rules 3; persist generation mismatch 2; client harness 2: silent resync, banner with unsent text; stagger 1), api +2 (a compacted document keeps its text and clients resync; the frozen backstop), stack +2 (T-S10 compaction across two replicas is skipped while a viewer is connected on the other one and runs once both are empty; T-S11 a compare-and-set race with a persist from the other replica leaves the text intact), no new load or docs tests.
- **Floors after 2f, replacing the earlier plan (unit 272, api 107, docs 19, load 4, stack 47):** unit **286**, api **109**, docs 19, load 4, stack **49**. Per sub-phase they rise with the sub-phase that adds the tests; no sub-phase falls below its floor.
- **Run time:** two more stack tests add about 1.5 to 2 minutes, so the estimate after 2f becomes about 33 to 36 minutes. The 30-minute P5-D7 trigger was already crossed by the earlier estimate (31 to 34 minutes); it is reported, with options, at the 2f-6 stop as planned.

**Approved 2026-12-01:** P2-F3 items 1 to 5, O1 (compaction is skipped when Redis is down) and the new floors; the three interface changes are approved in principle, each is shown when drafted, before it is implemented. The P5-D7 run time (33 to 36 minutes) is an estimate: when a full run is measured above 30 minutes, options are presented then, not decided.

## 6. Sub-phases

Each sub-phase follows the same sequence: tests first (including a characterization test of any old behaviour that is touched), then the code, then the mutation checks, then the gate. The architect approves each gate. **Every gate also checks that no new source file is git-ignored** (`git status --ignored`; the parent `.gitignore` starts with `*`, so new files need `git add -f`) and runs the clone-mode deploy and clean-checkout tests after any sub-phase that adds files. Gates run the affected groups; the full suite runs at 2f-0 and 2f-6.

- **2f-0 Baseline and guard (no product code).** *Amended at the 2f-0 stop, approved 2026-12-01:* the baseline is the existing commit `2d8e5d7` and the guard goes first, because a commit that holds the test-path fixes cannot be green under the old guards (see P2-F2). **C1:** `tests/unit/tests-frozen.test.js` (E2) with the complete allow-list for the whole of 2f, the deletion of the two old guards, the recorded check script `tests/helpers/verify-freeze-baseline.js`, the re-scope of `phase6-no-runtime-change.test.js` to `ca42573..2d8e5d7` (the old Phase 6 guard fails on the deleted guards otherwise), the dated note in `adrs/0013-test-strategy-and-frozen-tests.md`, and the guard's own mutation checks. **C2:** the docs-move path fixes in the four `tests/docs` files, README lines 85 and 193, the P2-F1 and P2-F2 rows in the ADR "Left out" table, the frontend files (`public/app.css`, `public/index.html`), the docs move, the log and this plan. **Gate:** the full `DEPLOY_SOURCE=worktree npm test` is green in a checkout on a real branch with a real `node_modules` copy; `git status` and `git diff --cached --stat` shown before each commit; clone-mode tests run after each.
- **2f-1 Early spikes (the risky unknowns first).** S1: the Redis adapter carries binary updates across two replicas (stack test T-S1; asked for early). S2: the bundle builds from a one-off script, is reproducible, loads and syncs in headless Chrome; its real size is measured and reported against the 600 KB budget. S3: worst-case update size, the CPU cost of the pre-check and the apply, the memory of a realistic open document and of a fragmented one, and the size of a rewritten `ydoc` per persist (the open items, and the inputs of section 5c). S4: the vm harness runs the page glue with the real `yjs`, a fake editor and `fake-indexeddb`. **Gate:** results reported; the memory limits and the alert rule decided; no product behaviour changed.
- **2f-2 Storage.** Migration 006 (`documents.ydoc bytea`); additive storage port (`DocumentState.ydoc`, `saveContent` with an optional `ydoc`, cleared when omitted); memory fake, contract cases and the Postgres adapter; the mappers still never expose `ydoc`. **Gate:** the storage contract passes on both implementations; `golden-shapes` and `key-pins` unchanged; migration 006 on existing data (T-S3).
- **2f-2 record (2026-12-01).** Approved by the architect: migration 006 (`ydoc bytea`, `generation integer NOT NULL DEFAULT 0`), `saveContent` with an optional `ydoc` plus `expectedGeneration`, `compact`, and `loadCollab(id, known)` (the persist tick reads version and generation first and gets the ydoc only when they differ from what this replica last wrote). **Changed from the draft at the architect's direction:** `saveContent` without a `ydoc` does not bump `generation`; PUT and restore go through the engine (open if needed, flush, `replaceText`) and persist with `ydoc` through the normal compare-and-set; the only path that discards a Yjs state is the open-time check (D3: no ydoc, or projection different from `content`), which rebuilds and bumps `generation` through `compact`. `saveContent` without `ydoc` stays in the port for the Phase 4-5 code until 2f-4 and for rollback; the port documents it. **One deviation, reported:** `DocumentState` (the result of `load`) does not gain `ydoc` and `generation`: a frozen contract case compares the whole `load` result with a literal, so the two fields are returned only by `loadCollab`; the domain and the mappers never see them. New: `tests/contract/documents.contract.js` 5 cases (run on the fake and on Postgres), `tests/stack/migration-006.test.js` (T-S3). Mutation checks (compact and `loadCollab` ignoring the generation, in the fake and in the adapter; the ydoc save ignoring it in the adapter) each failed the intended cases and were restored. Floors: unit 229 -> 234, stack 39 -> 40.
- **2f-3 Engine.** `src/infrastructure/ports/collab.js`, `src/infrastructure/adapters/yjs.js`, the deterministic seed, the engine contract tests (T-U3), the limits. **Gate:** T-U3 passes with mutation checks; `layers.test.js` accepts the single `yjs` import site.
- **2f-3 record (2026-12-01).** Built as approved: `src/infrastructure/ports/collab.js`, `src/infrastructure/adapters/yjs.js` (the only `yjs` import; `layers.test.js` learned it), `tests/unit/collab-engine.test.js` (T-U3, 11 tests, real yjs documents as the clients). Port changes and the D3 rebuild rule are recorded as the 2f-3 amendment of P2-F1 in the log. Mutation checks, each caught by the intended test and restored: the seed ignoring the generation, the text limit off by one, a replayed update counted twice, characters counted instead of bytes, non-text content allowed, no projection check on open, `mergeStored` not updating the byte count, an unreadable state vector throwing. One shortcut: `apply` computes the exact text size with a full `toString` only when a bound check is ambiguous (about 1 ms at 100 KB); an incrementally kept count is the upgrade if the load test shows a cost. Floor: unit 234 -> 245.
- **2f-4 Server path.** Use cases U16-U18, the real-time handlers (sync, update, the persist tick with the diff broadcast, eviction), the gateway and the Redis fan-out for binary, the persist with compare-and-set, bounded retries and the revision rules, PUT and restore as flush-then-replace in one write, the rights check, the limits and the frozen document, the SIGTERM flush, the close on delete, the metrics, the startup check in `server.js` (`assertCollabEngine`), the approved memory limits and the alert rule. **The `edit` event stays as a temporary alias, so the old page and the old tests stay green.** **Gate:** AC-F2 to AC-F6, AC-F8, AC-F9, AC-F13, AC-F16 to AC-F19 and AC-F22 pass on the real stack through nginx; `application-documents`, `application-revisions`, `handlers-docs`, `handlers-phase4` and `route-shape` pass unchanged (the two D5 conditions).
- **2f-4 record (2026-12-02).** Built as approved in the log (P2-F1 amendment 2f-4, P2-F3 amendment, P2-F2 amendment): U16-U19 in `src/application/collab.js`, U4, U5 and U13 through the engine (flush, replace and write in one), `Document.persistLive`, the gateway methods, the persist loop in `src/web/realtime/collab-loop.js`, the metrics, the `CollabPersistFailing` alert (4 rules), `mem_limit: 2560m` and `--max-old-space-size=2048` (provisional), the startup check and the SIGTERM flush in `server.js`. Tests: unit 245 -> 291, api 99 -> 112, stack 40 -> 47, load 3 -> 5 (`tests/run.js` now runs `tests/load/*.test.js` one file at a time; allow-list entry approved 2026-12-02). Measured full run: unit 1.1 s + docs 0.1 s + api 71.9 s + load 349.7 s (without the new load file) + stack 1,238.8 s = 1,661.6 s (27.7 min); with the new load file the load group measured 446.2 s (5 tests, all green), so the full run is about 1,758 s = **29.3 min**. The collab load at 100 updates/s: p95 5.0 ms (NFR2 threshold 500 ms), 3,321 of 3,321 updates acknowledged, 675 persists of about 100 bytes of `ydoc`; at 400 updates/s (report-only) p95 2.4 ms. **Under the 30-minute P5-D7 trigger, with a thin margin.** Load at 100 updates/s: p95 4.9 ms over 3,321 updates, 674 persists of about 100 bytes of `ydoc`, 0.7 MB of WAL; at 400 updates/s (report-only): p95 2.5 ms over 13,240 updates, 1,357 persists of about 185 bytes, 1.15 MB of WAL (tiny documents: the figures say nothing about fragmented ones). Two bugs found by the unit tests and fixed: `persistLive` threw a code that is not in the domain's error list (it now throws `limit_reached` with `details.reason = 'content_too_large'`), and U18 could lose an update that landed between its dirty check and its snapshot. Known test limit: the PUT-after-typing and SIGTERM tests can, about 1% of the time, meet a persist tick first and then not exercise the flush path (they still pass). **Corrections (2026-12-02, paired runs):** (1) this record's reading that the write load test was unchanged by 2f-4 was wrong: write p95 at 400 writes/s measured 198-1,054 ms with 2f-4 against 10-11 ms at `a0cb8cf` (100 writes/s: 12.9-13.5 against 9.3-9.4 ms), in three of three paired runs; the 588 ms of the full run is the same effect. The 400 writes/s PUT test is warm-up sensitive (a cold stack alone measured 237 ms even at `a0cb8cf`), so it is always read after the 100 writes/s test. Cause, options and decision: P2-F1 amendment 2f-4b. (2) The "about 1%" limit above applies to the SIGTERM test; the history tests failed about half the time in isolation when nginx sent the PUT to the replica that did not hold the typist's document, so they now send it to `app1` (2f-4b).
- **2f-5 Client.** Commit the bundle and its checksum test, rewrite the `doc.html` script (sync, updates, IndexedDB, banners, the status rule, the `too_large` flow, the local copy clearing, accessibility), update `design-standards.md` (the exception, the editor, the banners, the save-status states), remove the `edit` alias and retire the obsolete tests **in the same commit as the new ones**. **Gate:** AC-F1, AC-F7, AC-F11, AC-F14, AC-F15, AC-F20, AC-F21; the UI standards tests pass; the real-browser smoke test and its manual checklist are recorded; a manual check at 360 px and 1024 px.
- **2f-5 record (2026-12-03).** Built as in the log (P2-F1 amendment 2f-5); the architect approved the 10 s save-status timeout, the retry handling of `busy` and the generic restore banner (AC-F8 amended, "Restored by <user>" **not met**, a recorded deviation), and chose option 3 for the P5-D7 trigger (fast set per commit, full set at sub-phase and phase ends). Full run: 1,815 s (30.3 min), unit 310, docs 18, api 114, load 5, stack 47. Real-browser smoke test (`node tests/smoke/editor-smoke.js`, Chrome 157, headless, DevTools protocol, no extra dependency): **21 of 21 checks pass**: the editor mounts and the page reaches "Saved"; accessible name "Document text" with role textbox; `aria-busy` cleared; "Saving..." on typing and "Saved" after the persist; 3 px focus ring; Tab leaves the editor; Ctrl+Z undoes own typing; a second tab converges both ways; **IndexedDB in the real browser** (a local copy named for the user and document; offline text shown "Offline: kept in this browser"; after closing the tab the text is shown from the copy on return and synced to the server, the IndexedDB gate of S2); no sideways scroll at 360 px (screenshots at 360 and 1024 px in the session scratchpad); a Viewer's editor not editable with the badge and still receiving text; an over-limit paste shows the `too_large` banner with the text kept; no uncaught error in any tab. **Manual checklist (not automated, to run once per phase):** screen-reader announcement of the save status and the banners; IME composition (for example Hebrew or Japanese input) in the editor; touch selection on a phone; Safari and Firefox (the smoke test ran Chrome only); focus order of the top bar. The first smoke runs found two things: the Viewer delete-set bug above, and an uncaught IndexedDB error that came from the test itself (two users in one browser profile), fixed in the test by a second profile.
- **2f-6 Verification and summary.** The full suite and its measured duration, the load test of the persist and sync path (including the `ydoc` bytes per persist), a **paired before/after p95 in one session** (the Phase 4 lesson), the as-built diagram for the architect's approval, an ADR note that 0006 is superseded (keeping the structure that `phase6-adrs.test.js` checks), the guard re-frozen at the 2f end commit (the P2-F2 "Revisit when"), the tag `pre-2f` for rollback, and `phase2f-summary.md` (requirements, decisions, status), the sole input for the next session together with the log.

## 7. Test plan, the floor arithmetic, and the run time

Counts are the counts of the run (`tests/run.js`). A retired test is removed in the same commit as its replacement, so no commit is below a floor. Contract cases added to the shared contract files raise the counts further and are not counted here.

| Group | Floor now | Retired or replaced | New or replacement (planned) | Planned count | Never below |
|---|---|---|---|---|---|
| unit | 227 | 17 | 62 | 272 | 227 |
| api | 99 | 38 | 46 | 107 | 99 |
| docs | 18 | 0 | 1 | 19 | 18 |
| load | 3 | 0 | 1 | 4 | 3 |
| stack | 38 | 0 (modified tests keep their names) | 9 | 47 | 38 |

Retired: unit 17 = the two old guards (1 + 6), the edit relay and edit validation tests (2 + 1), `ui-save-status` (3), `ui-delete` (4). api 38 = `ui-contract` 16, `ui-realtime` 15, `ui-phase4` 4, `realtime` 2, `realtime-auth` 1. The counts were checked by a reviewer against the test files; the unit group has 185 static tests plus loop-generated ones up to 227.

**Per-sub-phase floor table (count after each sub-phase; every value is at or above its floor).**

| After | unit | api | stack | load | docs | What changes |
|---|---|---|---|---|---|---|
| now | 227 | 99 | 38 | 3 | 18 | |
| 2f-0 | 229 | 99 | 38 | 3 | 18 | old guards -7, new guard +9 |
| 2f-1 | 229 | 99 | 39 | 3 | 18 | T-S1 |
| 2f-2 | 229 | 99 | 40 | 3 | 18 | T-S3 |
| 2f-3 | 243 | 99 | 40 | 3 | 18 | T-U3 +14 |
| 2f-4 | 264 | 112 | 46 | 4 | 18 | T-U2 +6, T-U4 +15; T-A5 +2, T-A6 +1, T-A7 +10; T-S2, S4, S5, S6, S7, S8 +6; load +1 |
| 2f-5 | 272 | 107 | 47 | 4 | 18 | unit -10 +18 (T-U5 14, T-U6 3, T-U7 1); api -38 +33 (T-A1 16, T-A2 13, T-A3 4); T-S9 +1 |
| 2f-6 | 272 | 107 | 47 | 4 | 19 | docs +1 |

The api and unit totals are targets; the floors are raised to the real counts at the end of 2f. Floors are group totals, so the guard also checks that a modified file does not lose tests (P2-F2).

**Unit (62).**
- T-U1 guard (9): baseline reachable; deleted files absent; unlisted files byte-equal to the baseline `2d8e5d7`; modified files exist and carry a reason; sha256 pins; floors rise only; no skip, todo or only, and `package.json` scripts unchanged except the allowed additions; no source file is git-ignored; a modified file does not lose tests.
- T-U2 update handlers (6): relayed from a joined editor; a Viewer's update dropped; not joined dropped; oversize gives `too_large`; malformed dropped; sync answers the diff.
- T-U3 engine contract (14): convergence in random order; idempotent re-apply; sync in both directions; the pre-check at 102,400 and +1; the cap at 262,144 and +1; multibyte byte count; open from text and from `ydoc`; `mergeStored` is commutative; `replaceText`; projection equals the text; the deterministic seed is identical for two opens; a replayed update is not double-counted; an update with missing dependencies stays pending; `assertCollabEngine` accepts the real engine and rejects `undefined` and a partial engine (the startup check of `server.js`).
- T-U4 use cases (15): U16 sync; U17 for an editor; U17 forbidden for a Viewer; compare-and-set retry converges; a merge over `MAX_TEXT` freezes the document; the revision rules with the last editor; a persist with no change does not bump `version`; the merge brings the peer text and returns the diff to broadcast; retries are bounded and counted; PUT and restore flush in one write and take the revision from the flushed text; eviction (never dirty, 60 s, least recently used at 500); an update arriving during eviction is kept; delete closes the engine and a missing row means gone; `open` rebuilds from `content` when the projection differs; SIGTERM flushes dirty documents.
- T-U5 UI units (14): save status (6: "Saving..." on input; "Saved" only on a covering `saved`; stays "Saving..." on a non-covering hash; "Not saved" after the timeout; the offline status; typing back to the saved text); delete (4); IndexedDB cleared on logout, delete and "gone" (1); the open or quota error status (1); the `too_large` flow with "Copy my text" and the local copies discarded (1); a different user signing in on the same browser finds no copy of the previous user's text and nothing of it is synced (1).
- T-U6 bundle (3): checksum; budget; the bundled Yjs version equals the lockfile.
- T-U7 editor configuration (1): the glue gives the editor an accessible name, binds no Tab, and injects no colour literal.

**Api (46).**
- T-A1 editor page (16): load and enable; "Document not found"; an edit is persisted within the debounce; **T-A4: unsynced text survives a tab close and syncs on return**; IndexedDB unavailable; two tabs of one user converge; reconnect resends what the server lacks; the `too_large` banner and resync; **the rejected text does not come back after a reload**; the "Restored by" banner; the forbidden banner after a demotion; the gone banner after a removal; "Saved" after the persist; socket blocked then unblocked; an old IndexedDB copy merges with a newer server state; a demoted-to-Viewer page is not editable, its unsent edits are not shown as "Saved", and "Copy my text" works.
- T-A2 convergence (13): a peer on the other replica converges; **concurrent typing converges with no 409**; catch-up after a reconnect; surrogate pairs; the undo history; logout closes the socket and goes to login; an Origin-refused handshake does not send the user to login; offline edits on both clients merge; concurrent delete and insert; inserts at the same position are identical everywhere; three clients; a late joiner gets the full state; a replayed update has no effect.
- T-A3 (4): R9 Viewer read-only and still receives text; R7; R8; restore converges with the banner.
- T-A5 (2): **100 updates at the 100 ms cadence, other replica and through nginx, p95 < 500 ms (NFR2, the same threshold)**; malformed and oversized updates dropped.
- T-A6 (1): updates are accepted only from a socket that joined the document.
- T-A7 (10): a PUT is visible live; a restore is visible live; a stale PUT is 409 after persists bumped `version`; an over-limit update is rejected and the text is unchanged; a document without `ydoc` opens from its text; a PUT after live unpersisted typing keeps that text in a revision; a restore after live typing has it in `before_restore`; two replicas opening a legacy document at once end with the text once; a stale `ydoc` is rebuilt from the newer `content`; deleting an open document closes it on both replicas.

**Docs (1):** the log has the P2-F1 and P2-F2 headings with the five fields and P2-D3b marked SUPERSEDED. **Load (1):** the persist and sync path (asserted at 100 updates/s, report-only at 400, like the existing write test), reporting the `ydoc` bytes per persist and the WAL growth. **Stack (9):** T-S1 Redis carries binary across replicas; T-S2 persist with compare-and-set across two replicas under contention; T-S3 migration 006 on existing data; T-S4 restore across replicas; T-S5 a gap left by a Redis outage is repaired by the persist tick; T-S6 a persist survives a database blip with no loss; T-S7 edit, SIGTERM, restart, the text is present; T-S8 an old-code write to `content` alone, then open, so `content` wins; T-S9 database paused: the status shows "Not saved" within its bound, never stuck on "Saving...".

**Mutation checks** (break the code on purpose, see the test fail, restore): the size cap, the pre-check, the Viewer drop, the compare-and-set retry, the unchanged-persist skip, the persist safety net and the freeze, the projection equality and the stale-`ydoc` rebuild, the `too_large` discard, the SIGTERM flush, the eviction rule, the IndexedDB return path and clearing; and the guard itself (a modified unlisted file, a restored deleted file, a lowered floor, a planted skip).

**Run time and the P5-D7 trigger.** The full run takes about 22 min today (measured in this session on 2026-12-01: 1,322 s = unit 0.9 + docs 0.1 + api 72.6 + load 354.5 + stack 893.6; the stack figure is slightly low because three stack tests failed early for a reason in my temporary checkout, not in the code; P5-D7 recorded 23.5 min). The plan adds 9 stack tests, 1 load test and a larger api group; a reviewer estimated about 31-34 minutes (an estimate, not a measurement). It is measured at 2f-6 and at each full run. **If a measured full run passes 30 minutes, that is the "Revisit when" trigger of P5-D7, and the architect decides.** Options to present then (a draft, nothing decided): (1) keep `npm test` as it is and accept the longer run at the phase end (P5-D7 option A, with the trigger acknowledged); (2) run stack test files in parallel on separate test projects (ports differ), which touches timing-sensitive tests; (3) split `npm test` into a fast set (unit, docs, api) for each commit and the full set at sub-phase ends and at the phase end; (4) shorten the long fixed waits (the 61 s P4-D4 wait, failover and monitoring timings), which edits frozen tests. Until then the gates run the affected groups.

## 8. Risks and unknowns, in order

1. **Replicas do not see each other's updates through the relay** (verified): resolved by D1 (the persist tick), with a server-side subscription only if S3 shows a need; the staleness of a late joiner's state (about 1 s) is accepted.
2. **Redis binary payloads** are unverified (spike S1, first).
3. **Bundle size** of CodeMirror 6 + Yjs + IndexedDB is unknown until measured (S2); the 600 KB budget is a proposal.
4. **Worst-case update size, CPU and memory** are estimates (S3); the memory limits in section 5c depend on it; a fragmented document can be 12-20 MB.
5. **A PUT is a replace transaction.** The flush bounds the loss on the handling replica; text unpersisted on the other replica survives as fragments (stated in P2-F1 a and d).
6. **Harness for the page** (PL-5): the vm run tests the glue only; CodeMirror's behaviour rests on the browser smoke test and a manual checklist.
7. **IndexedDB on a shared computer** keeps a copy of the text on the device until logout, delete or "gone" (P2-F1 b2).
8. **Run time** may pass the P5-D7 trigger (section 7).
9. **New source files are git-ignored** by the parent `.gitignore`: a gate checks it at every sub-phase.
10. **Rollback.** Migration 006 is additive, so old code still runs after a rollback, but old code writes `content` only; the stale-`ydoc` check on open (D3) makes a redeploy safe. The tag `pre-2f` is set before 2f-1.

## 9. Target architecture diagram (cumulative, Phase 0-5 as built plus the 2f target)

Drafted on top of the approved as-built diagram in `architecture-decisions.md`. **Pink fill with a thick pink border = new in 2f; a dashed pink border on an earlier fill = changed in 2f.** It parses and renders with Mermaid 10.9.1. The diagram in the log is not changed until 2f is built (then it is updated to the as-built state and shown for approval). A rendered copy (SVG and PNG tiles) is in the session scratchpad for review.

```mermaid
flowchart TB
  user([User])
  operator([Operator])

  subgraph PRES["Presentation layer: browser"]
    login["login.html<br/>Sign in or create an account<br/>Continue with Google"]
    idx["index.html<br/>documents list (own + shared, from the API)<br/>create, log out"]
    doc["doc.html<br/>CodeMirror 6 editor on a Yjs document<br/>sync + updates over the socket, no autosave PUT<br/>banners: too_large, Restored by, forbidden (R7),<br/>gone (R8); R9 Viewer read-only via access/me"]
    bundle["public/vendor/editor.bundle.js<br/>Yjs, CodeMirror 6, y-codemirror.next,<br/>y-indexeddb; committed, checksum-tested"]
    idb[("IndexedDB<br/>local copy: unsynced updates<br/>survive a tab close")]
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
    root["server.js: composition root<br/>builds adapters, createApplication,<br/>AuthService, real-time handlers,<br/>createApp(deps); 60 s sweep timer"]
    subgraph WEB["Web layer: src/web (app.js, http, realtime)"]
      mw["Middleware pipeline 1-6<br/>route() passes ApplicationError<br/>6 error mapper: one table, DomainError<br/>+ ApplicationError codes (bodies unchanged);<br/>sets saveConflict"]
      routes["Route handlers: input-format checks,<br/>one call (use case or AuthService),<br/>return the output; no repository"]
      rth["Real-time handlers<br/>handshake, join (U14), sync, update<br/>(edit right stored at join, size cap)<br/>persist tick: merge, diff broadcast,<br/>flush on SIGTERM<br/>sweep: sessions, then U15"]
    end
    subgraph APL["Application layer: src/application (imports application, domain, node:crypto only)"]
      uc["Use cases U1-U15 (index.js: createApplication)<br/>+ U16 Sync, U17 ApplyUpdate, U18 Persist<br/>U4 PUT and U13 restore: flush, then<br/>replace transaction in one write<br/>plain input; load, ask the domain, save,<br/>pull events after the write resolved"]
      map["mappers.js<br/>6 response DTOs"]
      disp["dispatcher.js<br/>event to effect: saved broadcast,<br/>disconnectFromDoc; a failed effect<br/>logged, counted kind unhandled"]
      aerr["errors.js<br/>ApplicationError: not_found,<br/>revision_not_found, conflict"]
    end
    subgraph DOM["Domain layer: src/domain (no imports outside, no globals)"]
      dagg["Document aggregate (root)<br/>title, content, version, owner,<br/>grants (max 50), revision summary<br/>can(), save, share, unshare, leave,<br/>restore, delete, toRecord<br/>+ persist from Yjs state (PL-3)"]
      ragg["Revision aggregate<br/>append-only, (document, number)"]
      dvo["Title, AccessLevel (value objects)<br/>7 domain events (pulled by use cases<br/>after the write resolved)<br/>DomainError (13 codes)"]
    end
    subgraph PORTS["Abstraction layer: src/infrastructure/ports (plain data)"]
      repo["Document / Revision / Session / User<br/>repositories: load, saveContent (+ ydoc),<br/>changeAccess, listForUser, levelsFor, ..."]
      gw["RealtimeGateway<br/>+ disconnectFromDoc<br/>+ sync and update messages (binary)"]
      collab["CollabEngine (collab.js)<br/>open, sync, apply, snapshot,<br/>mergeStored, replaceText"]
      idp["IdentityProvider"]
    end
    authsvc["src/infrastructure/auth-service.js<br/>AuthService: login state, callback<br/>(creates our session row), logout, me"]
    subgraph ADP["Adapters: src/infrastructure/adapters (the only library imports)"]
      pga["postgres.js<br/>pg Pool, max 20 per replica<br/>one-statement save (CTE), + ydoc,<br/>compare-and-set on version<br/>grant changes: FOR UPDATE"]
      sio["socketio.js<br/>rooms per document, document + user,<br/>and session; lower-case document ids"]
      rfo["redis-fanout.js<br/>soft dependency<br/>+ carries binary updates (spike S1)"]
      yja["yjs.js (new)<br/>merged Yjs doc per open document,<br/>size cap, pre-check, merge,<br/>deterministic seed, eviction (60 s, cap 500)<br/>the only file importing yjs"]
      wos["workos.js"]
      pma["prometheus.js<br/>+ doc_save_conflicts_total{shared}<br/>+ db_pool_waiting<br/>+ collab metrics (names in the plan)"]
    end
  end

  subgraph DATA["Data layer"]
    pg[("PostgreSQL 16<br/>documents + title CHECK, summary columns<br/>+ ydoc bytea (merged Yjs state)<br/>+ document_access, + revisions<br/>users, sessions")]
    redis[("Redis 7<br/>pub/sub only")]
  end

  subgraph OPS["Operations"]
    schema["schema (one-shot)<br/>migrations 001-006<br/>005: title pre-check, backfill<br/>006: documents.ydoc"]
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
  doc -- "HTTP + cookie: GET /api/docs/:id, access/me<br/>WebSocket: join, sync, update (binary), saved (+ restored)" --> nginx
  doc -- "loads once" --> bundle
  doc -- "unsynced updates (local copy)" --> idb
  share -- "HTTP + cookie: /api/docs/:id/access" --> nginx
  hist -- "HTTP + cookie: /revisions, /restore" --> nginx
  nginx -- "HTTP, load-balanced" --> mw
  nginx -- "WebSocket, load-balanced" --> sio
  root -- "createApp(deps)" --> mw
  root -- "timer: sweep" --> rth
  mw --> routes
  mw -- "maps DomainError codes" --> dvo
  mw -- "maps ApplicationError codes" --> aerr
  routes -- "one call, plain input" --> uc
  routes -- "auth routes" --> authsvc
  rth -- "join: U14; sync: U16; update: U17;<br/>persist: U18; sweep: U15" --> uc
  uc -- "load, ask, pull events" --> dagg
  uc -- "plain data" --> repo
  uc -- "open, sync, apply, snapshot,<br/>mergeStored, replaceText (bytes only)" --> collab
  uc --> map
  uc -- "events + write result" --> disp
  disp -- "saved, disconnectFromDoc" --> gw
  uc -- "U15: disconnectLocal" --> gw
  authsvc --> idp
  authsvc -- "users, sessions, ping" --> repo
  authsvc -- "logout: disconnectSession" --> gw
  dagg -- "creates" --> ragg
  dagg --> dvo
  sio -- "events" --> rth
  rth -- "session sweep: disconnectLocal" --> gw
  rth -- "sessions: handshake, session sweep" --> repo
  repo -. "implemented by" .-> pga
  gw -. "implemented by" .-> sio
  collab -. "implemented by" .-> yja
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
  classDef p2f fill:#fce4f3,stroke:#a0136b,stroke-width:4px,color:#000
  classDef p0f fill:#e8f0fe,stroke:#a0136b,stroke-width:4px,stroke-dasharray:2 2,color:#000
  classDef p1f fill:#e6f4ea,stroke:#a0136b,stroke-width:4px,stroke-dasharray:2 2,color:#000
  classDef p3f fill:#d9f2ef,stroke:#a0136b,stroke-width:4px,stroke-dasharray:2 2,color:#000
  classDef p4f fill:#fde2e2,stroke:#a0136b,stroke-width:4px,stroke-dasharray:2 2,color:#000
  classDef p5f fill:#ffffff,stroke:#a0136b,stroke-width:4px,stroke-dasharray:2 2,color:#000
  class idx p0
  class login,redis,prom,am,graf,operator p2
  class workos,google p2e
  class backup,dumps p1
  class css ui
  class wipe p2ec
  class dvo p4c5
  class share,hist,ragg p4
  class wos,idp p3
  class map,disp,aerr,authsvc p5
  class mw,routes p3c5
  class nginx p1c
  class bundle,idb,collab,yja p2f
  class doc p0f
  class pg,schema p1f
  class repo,gw,pga,sio,pma,rfo,rth,root p3f
  class dagg p4f
  class uc p5f
```

**What 2f adds or changes:** new: `editor.bundle.js`, the IndexedDB local copy, the `CollabEngine` port and the `yjs.js` adapter. Changed: `doc.html`, the real-time handlers (sync, update, the persist tick, eviction), the use cases (U16-U18; PUT and restore as flush-then-replace), the Document aggregate (persist from Yjs state), the repository and gateway ports, `postgres.js`, `redis-fanout.js`, `prometheus.js`, `server.js` (wires the engine, flushes on SIGTERM), PostgreSQL (`ydoc`) and the schema job (migration 006). Not drawn, as before: test doubles, contract tests, helpers and guards.

## 10. What I need from the architect to approve this plan

1. The sub-phases and their gates (section 6), in particular spikes before any product code and the C1-then-C2 commit sequence (amended at the 2f-0 stop).
2. The acceptance criteria AC-F1 to AC-F22 (section 3).
3. The test plan, the per-sub-phase floor table and the run-time handling (section 7), including the confirmation that no group's floor drops.
4. The explain-back of the remaining DRAFT fields of P2-F1 (parts b, b2 with the save-status rule, c, d) and of P2-F2, which the architect asked for before approving the plan (part a is confirmed; PL-3 is approved).
5. The target diagram (section 9).
