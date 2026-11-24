# Phase 6 summary (input for the next phase)

Sources of truth: `architecture-decisions.md` (every decision in the 5-field format, organized by phase, with the dated amendments; the Phase 6 section holds P6-D1 to P6-D7, the amendments of P6-D5 and P6-D6, and the known gap found in Phase 6; the **approved as-built cumulative diagram** at the top of the file, unchanged in Phase 6, with the note "nothing new in Phase 6", approved 2026-11-24). The Phase 6 deliverables: `adrs/` (ADRs 0001-0013 and the index `adrs/README.md`), `scaling-roadmap.md`, `phase6-analysis.md`. Plan and checklist: `phase6-plan.md`. Together with `architecture-decisions.md`, this summary is the input for a fresh session on the next phase; earlier summaries (`phase5-summary.md` and before) are history, superseded where this file differs.

Phase 6 was the capstone and **analysis only**: it changed no code the server runs, no prior test, no schema, no configuration and no client file (proven by `tests/docs/phase6-no-runtime-change.test.js` and one full run).

## 1. Requirements (Phase 6)
In Phase 6 documents, ACn means a Phase 6 id; earlier ids carry their prefix (P2-, P3-, P4-, P5-).

| AC | Acceptance criterion | How it is met | Test |
|---|---|---|---|
| AC1 | ADR portfolio for the material decisions of Phases 1-5; each ADR has Context / Decision / Alternatives Considered / Consequences with substantive content and real alternatives | `adrs/0001`-`0013`, a view of the log (P6-D3); `adrs/README.md` indexes them and lists every log decision no ADR carries, with a reason | `tests/docs/phase6-adrs.test.js` (structure: names, headings, cited paths, cited ids, every Phase 0-5 decision accounted for); content judged by the architect |
| AC2 | Scaling roadmap with progressive stages, concrete break points, architectural changes and rough cost per stage | `scaling-roadmap.md`: MVP 1,000, 10K, 100K, 1M concurrent users (P6-D5 and its amendment) | `tests/docs/phase6-roadmap.test.js` (R.1-R.4, every cost line sourced or marked as an assumption); two fresh-review rounds |
| AC3 | Analysis covers all five analyses, grounded in the code | `phase6-analysis.md`: one heading per checklist item 1.1-5.4, the code-level diagram (1.5), the vote table, findings, appendix | `tests/docs/phase6-analysis.test.js` (checklist headings, cited paths, the 1.5 diagram, R.5 triggers); two fresh-review rounds |
| AC4 | (Only if a PoC is attempted) | Not attempted: pick-never Event Sourcing (P6-D7) | n/a |
| AC5 | All Phase 1-5 tests still pass; no regression | no runtime or prior test file changed since `ca42573`; one full run at the end | `tests/docs/phase6-no-runtime-change.test.js`; the full `DEPLOY_SOURCE=worktree npm test` on `a5a3d89` (W4) |

Worksheet constraints: no rewrites (the optional PoC was the only code change permitted; the new `tests/docs/` files are the recorded exception of P6-D1); ADRs reflect decisions actually made (P6-D3); all previous tests pass.

## 2. What was decided (all approved by the Software Architect, 2026-11-24, every field explained back and confirmed)
Full text in `architecture-decisions.md`, Phase 6 section.
- **P6-D1 Test baseline (P5-D6 revisit):** the P5-D6 guard stays at `91fe0fd`, unedited; Phase 6 adds only new `tests/docs/` files; every test file that existed at `ca42573` stays unchanged except `tests/test-counts.json`, whose floors only rise.
- **P6-D2 Proving no runtime change; P3-A / P5-D7 revisit:** `tests/docs/phase6-no-runtime-change.test.js` against `ca42573`; unit and docs before each commit, clean-checkout and clone-mode after it; one full run at the end; `npm test` kept as it is.
- **P6-D3 ADRs as a view of the log:** past decisions only; each ADR names its source ids; the log wins on disagreement; Phase 6 verdicts live in `phase6-analysis.md` and the log, not as ADRs.
- **P6-D4 The code-level diagram comes from the import matrix** in `tests/unit/layers.test.js`; it shows imports, not runtime calls through injected ports.
- **P6-D5 Scaling roadmap inputs:** stages in concurrent users; cost method C (one sourced EC2 price as the unit, WorkOS from P2-E1, nothing else priced); history from P4-D4 plus an 8-hour assumption. **Amendment (after the W2 review, H2):** the 10K break point is revision history plus backups (P4-D4's storage trigger fires in days to weeks at 10K; every one of the 31 dumps holds all history), then write load on one Postgres primary; the pool is a tuning note (about 16 to 42 busy connections out of 40), fixed by config.
- **P6-D6 Verdicts:** CQRS not now, later for the list and search side only (body, version, join, access stay on the write model; a same-transaction projection first); Event Sourcing no; at most three services (documents with revisions, real-time, identity), real-time first, identity last, with an outbox, event ids, a broker and tracing as prerequisites; primary trigger team and deploy contention, secondary load. **Amendment (after the W3 review, H1 and H2):** real-time goes first because it **writes no data and owns no table** (it does read sessions and document levels), with best-effort effects and a different scaling profile; the CQRS trigger is the p95 of `http_request_duration_seconds{method="GET",route="/api/docs"}` near 200 ms (Postgres CPU only once an exporter exists).
- **P6-D7 Modular monolith, pick-never:** three modules (documents with history, live, identity), enforced later by a cross-module rule in `tests/unit/layers.test.js` (not built); pick-never Event Sourcing; no PoC.
- **Execution decisions recorded in the deliverables:** `phase6-plan.md` section 3.1 corrected to `git ls-files --others` without `--exclude-standard` (the parent repo's `.gitignore` starts with `*`); "1e operations choices" added to the "Left out" table; the T.1 path rule and its one exception (`src/adapters/memory/`, a rejected P3-D6 option); save-as-diff named in the roadmap as an option, **not decided** (H3 option A).

## 3. Architecture (as built)
**Unchanged.** The approved as-built diagram is the **"Architecture diagram (cumulative)"** at the top of `architecture-decisions.md` (Phase 0-5 as built, Mermaid 10.9.1, 40 nodes, 54 edges, 11 subgraphs, re-rendered 2026-11-24), with the note "Phase 6: nothing new in Phase 6". The system is as `phase5-summary.md` section 3 describes it: browser pages -> nginx -> two stateless Node 22 replicas -> PostgreSQL 16 and Redis 7 (soft dependency); WorkOS proves identity, our opaque session authorizes; Prometheus, Alertmanager, Grafana; one Compose host. Inside each replica: web -> application -> domain, infrastructure behind ports, `server.js` the only composition root.

The code-level view added in Phase 6 is `phase6-analysis.md` section 1.5 (generated from `tests/unit/layers.test.js`, rendered with Mermaid 10.9.1).

Phase 6 deliverables:

| Path | What |
|---|---|
| `adrs/0001-*.md` to `adrs/0013-*.md` | the ADR portfolio (committed in the plan, `68bf059`) |
| `adrs/README.md` | ADR index (source ids per ADR) and the "Left out" table |
| `scaling-roadmap.md` | four stages with load, break points, changes, cost; the backup and history trigger dated per stage |
| `phase6-analysis.md` | Analyses 1-5, the code-level diagram, the three-perspective vote, findings, appendix |
| `tests/docs/phase6-no-runtime-change.test.js` | T.2: no runtime or prior test change since `ca42573` |
| `tests/docs/phase6-adrs.test.js` | T.1: ADR structure and completeness against the log |
| `tests/docs/phase6-roadmap.test.js` | roadmap structure and cost sources |
| `tests/docs/phase6-analysis.test.js` | analysis structure, paths, diagram, triggers |

## 4. Status
Phase 6 is complete: plan `68bf059`, `850211e`, `e8859f5`; W1 `ef63206`; W2 `607d369`; W3 `a5a3d89`; W4 the full run on `a5a3d89`; W5 the commit that adds this file. Branch `CollabDoc`, not pushed. After every commit the clean-checkout and clone-mode deploy tests passed (api 99/99 in the fresh clone each time).

### Proven by an automated test
| Claim | Test | Last result and limits |
|---|---|---|
| AC5: no file under `src/`, `public/`, `server.js`, `scripts/`, `db/`, `nginx/`, `monitoring/`, `docker-compose.yml`, `Dockerfile`, `.dockerignore`, `.env.example`, `package.json`, `package-lock.json` changed or untracked since `ca42573`; no test file of `ca42573` deleted, modified, renamed or retyped; floors only rise | `docs/phase6-no-runtime-change.test.js` (4 tests) | Pass. **Limits:** needs the git history with `ca42573` (a shallow clone fails with a clear message); fails by design on any runtime change |
| AC5: all Phase 1-5 tests pass | the full `DEPLOY_SOURCE=worktree npm test` (W4) | Pass, exit 0, every group at its floor (section 7) |
| AC1 structure: names `NNNN-kebab-slug.md` with no gap; exactly the four headings, none empty; every cited repo path tracked; every source id is a log heading; every Phase 0-5 and side-task decision cited or listed under "Left out" | `docs/phase6-adrs.test.js` (5 tests) | Pass. **Limit:** structure only; check 5 sees headings with an id (P0-1, D2b, Item 7, P2-S1, UI-D1, ...) |
| AC2 structure: at least three stages; each with a break point that has a number, a change and a cost; every `$` or unit cost line names a source or "assumption" | `docs/phase6-roadmap.test.js` (3 tests) | Pass. **Limit:** structure only |
| AC3 structure: one heading per checklist item 1.1-5.4; cited paths tracked; the 1.5 Mermaid diagram; every trigger of Analyses 2-4 names a stage or a named metric | `docs/phase6-analysis.test.js` (4 tests) | Pass. **Limit:** structure only; a requirement-type trigger is written inside a metric line |
| Every Phase 1-5 guard still holds (Phase 1-2 against `296990d`, P5-D6 at `91fe0fd`, the pinned characterization files, the skip ban) | `unit/prior-tests-unchanged.test.js`, `unit/phase4-tests-unchanged.test.js` | Pass; the new files pass the skip ban |

**Mutation checks: 20, all caught** (each broke a file on purpose, confirmed the right test failed, then restored it):
- **W1 (10):** T.2: a `src/` file changed; `tests/fakes/test-app.js` changed; an untracked file in `src/`; a prior test file deleted; a floor lowered. T.1: an ADR renamed off-pattern; a heading deleted; a missing path cited; an unknown decision id cited; a "Left out" row removed.
- **W2 (6, run on each revision of the roadmap):** only two stages; a break point removed; a break point without a number; a change removed; a cost removed; the source dropped from a cost line.
- **W3 (4, run before and after the review fixes):** a checklist heading removed; a missing path cited; the 1.5 diagram removed; the stage removed from a trigger.

**Fresh reviews:** W2 two rounds (H1-H4, M1-M5, L1-L6, then H1-H3, M1-M6, L1-L5), W3 one full round (H1-H4, M1-M9, L1-L9) and one round on sections 2.9 and 4.2 (H-a, M-a to M-c, L-a to L-d). Every finding was checked against the code; one was rejected (W3 L4: the load-test line numbers were right); the ones that changed a decision became the two dated amendments; the rest were fixed.

### Measured
- **Full run (W4, `a5a3d89`):** about 1,406 s (23.4 min): stack 984.6 s, load 349.2 s, api 71.5 s. Under the P6-D2 / P5-D7 triggers (30 min total, 20 min stack).
- No performance comparison was needed: no runtime code changed.

### Assumed (not proven by a test)
- **Every roadmap number beyond the MVP:** estimates from the Phase 1 sizing; the 1M stage is extrapolated; every unit count is a guess for scale on one instance type, compute only; the backup dates assume a 1 TB backup disk and raw dumps; the history figures are an upper bound (24-hour typing, no retention) next to an 8-hour assumption.
- **The analysis figures marked as assumptions:** about 346 GB/day of full-text save events, about 52 GB/day of deltas, every pay-off user count (about 10,000 concurrent), 30-40 developers, about 2.5 full runs per hour.
- **The content quality** of the ADRs, the roadmap and the analysis rests on the architect's review and the fresh reviewers, not on a test.

## 5. Known shortcuts and gaps
- **U15 reads the access rule directly (found in Phase 6).** `src/application/realtime.js` (U15 `checkLiveAccess`) calls `AccessLevel.allows`, while `src/domain/access-level.js` says `Document.can()` is the only reader. Recorded only; fix when runtime code next changes (route U15 through `Document.can()` or correct the comment). A module rule (P6-D7) would flag it.
- **Read p95 < 200 ms is asserted only at 100 writes/s;** the 400 writes/s run is report-only (`tests/load/load.test.js` lines 3-4 and 441-442).
- **The load test saves compressible content** (`'x'.repeat(...)`, lines 168-170) for 60 s, so the measured write p95 says little about 20 KB of real text and never includes a revision insert (P6-D5 amendment). The first real load test with realistic content is a Stage 2 change in the roadmap.
- **Save-as-diff is undecided (W2 review H3, option A).** Sending only the changed part on save would cut writes, WAL, ingress and history before any sharding; it reopens the full-text save payload of ADR 0006 / P2-D3b. Named in `scaling-roadmap.md` Stage 3, not decided.
- **The CQRS trigger series has limits:** `http_request_duration_seconds` has no status label, so fast 401 and 503 answers are in the list's p95; the buckets around 200 ms are 100, 200 and 500 ms; no alert rule watches it (read on the dashboard). No Postgres exporter exists, so the CPU trigger is not collectable.
- **History and backups are the first break point (P6-D5 amendment):** every save that records a revision keeps a full 20 KB copy and all 31 dumps hold all history; no retention policy, compression or separate history backup exists. At MVP the backups pass 70% of an assumed 1 TB disk in weeks.
- **The module rule of P6-D7 is not built;** today `src/web/realtime/handlers.js` imports the session middleware (identity), and U14/U15 call the documents repositories directly.
- **The P5-D6 allow-list was not re-baselined** (P6-D1 chose a second check instead); `tests/fakes/test-app.js` and `tests/unit/public-collision.test.js` are protected by T.2 since `ca42573`, not by the P5-D6 guard.
- **Appendix verdicts (the items Phase 5 marked "Phase 6 analysis only"):** rate limiting and CORS not now beyond the two nginx limits (login and callback, share route); a `level` on `GET /api/docs` not now (it would come from the list projection); the `{ code, requestId }` error envelope not now (additive later, one place). Triggers in `phase6-analysis.md`, appendix.
- **DRAFT fields of earlier phases** that Phase 6 did not confirm stay DRAFT (for example "1e operations choices"); confirming them is the architect's call.
- **Carried open items (not Phase 6 work):** TLS and our own Google OAuth client before go-live; open risk P2-E8 (WorkOS-side deletions reach our sessions only through the README runbook); `scripts/workos-hash.js` and the historical hash-import staging check kept until the architect decides; the carried gaps in `phase5-summary.md` section 5 (best-effort effects with no outbox, the effect-error log line without `requestId`, the layer scans seeing literal `require` only, the 61 s AC5 revision waits, one host, no tracing).

**Lessons (method):**
- Verify every reviewer finding against the code before acting: in W3 one finding was wrong (the line numbers), and in W2 and W3 findings showed that text approved in P6-D5 and P6-D6 was false in the code; the fix was a dated amendment, not a silent edit.
- A test that checks "a trigger names a metric" only helps if the metric can actually see the thing: the first CQRS trigger named a load report that never called the list.
- Shell edits across a 3,700-line log can hit unrelated lines (W2: two Phase 2 DRAFT markers were removed by one `sed` and restored); check the diff for removed lines before staging.

## 6. What the next phase must keep stable (the as-built contracts)
Everything in `phase5-summary.md` section 6, unchanged by Phase 6:
- the document shape `{ id, title, content, version, createdAt, updatedAt }` and the list shape; every route and its contract (C1-C15, the access and revision routes); `X-Request-Id` on every HTTP response; the version/409 mechanism; the status order 401 -> 503 -> 401 -> 400 -> 404 -> 403 -> 400 -> 409 -> 503 and every error body;
- the sockets (join ack `{ ok: true }`, `saved { docId, version, hash }` plus `restored: true` on restore, server-initiated disconnects, the access sweep); the client rules R1-R9 and `design-standards.md`; the identity model (WorkOS proves identity, our opaque session `sid` authorizes; logout revokes at once and closes the session's sockets); the nginx limits; the metric names;
- the two approved Phase 5 behaviour changes (P5-D4 effect errors answer 200/204 and count as `unhandled`; P5-D1 D2a `access sweep skipped`);
- the layering of P5-D5, checked by `tests/unit/layers.test.js`; the application API (`createApplication` with its 15 use cases and `dispatch`), the dispatcher map, the wiring of `createApp(deps)`, `createRealtimeHandlers` and `createAuthService`; the ports (a change changes the contract file and both implementations, with approval).

**Added by Phase 6:**
- **The ADRs are a view of the log (P6-D3).** A new decision goes into `architecture-decisions.md` first. `tests/docs/phase6-adrs.test.js` check 5 excludes only ids starting with `P6-`, so **a new decision heading of the next phase (for example `P7-D1`) must be cited by an ADR's "Source in the log" line or added to the "Left out" table of `adrs/README.md`**, or the docs group fails. Whether the next phase writes new ADRs is its own decision.
- **The deliverables stay consistent with the log:** `scaling-roadmap.md` and `phase6-analysis.md` follow P6-D5 to P6-D7 with their amendments; if a later decision changes a verdict or a trigger, the log is amended first and the documents follow.
- **Tests:** every AC test keeps its meaning. Phase 1-2 files are frozen against `296990d`; every test file at `91fe0fd` is frozen except the P5-D6 allow-list; `tests/unit/golden-shapes.test.js` and `tests/unit/key-pins.test.js` are pinned by sha256; every test file that existed at `ca42573` is unchanged except `tests/test-counts.json` (T.2); the four Phase 6 `tests/docs/` files are new and keep their meaning. Floors (`tests/test-counts.json`): **unit 227, docs 18, api 99, load 3, stack 38**; they only rise.
- **The next phase that changes runtime code or a prior test will fail `tests/docs/phase6-no-runtime-change.test.js` by design.** That is P6-D1's and P6-D2's "Revisit when": a real re-baseline (a new baseline commit for the guards, the allow-list closed, the pinned list re-checked) is a decision for the start of that phase, before any code changes.
- **P3-A / P5-D7 / P6-D2:** `npm test` stays as it is; revisit when a full run passes 30 minutes, the stack group passes 20 minutes, CI becomes the bottleneck, or the next phase changes runtime code.

## 7. How to run the tests
Prerequisites: Linux, Docker with Compose v2, Node 22, network access for image pulls. No `.env` is needed for `npm test`.

```bash
npm ci
```
Fast, no infrastructure (about 1 s):
```bash
npm run test:unit
```
The document checks, including the four Phase 6 checks (needs the git history that contains `ca42573`):
```bash
npm run test:docs
```
Everything (unit, docs, api, load, stack; about 23.5 min):
```bash
npm test
```
To test uncommitted changes (the deploy and clean-checkout tests otherwise clone the committed state):
```bash
DEPLOY_SOURCE=worktree npm test
```
After a commit, the two tests that clone the committed state:
```bash
node --test tests/stack/clean-checkout.test.js
```
```bash
DEPLOY_SOURCE=clone node --test tests/stack/deploy.test.js
```
Opt-in, against a real WorkOS staging environment (reads the keys from `.env`):
```bash
npm run test:workos
```
Clean up an interrupted run only with `docker compose -p <test project> down` for the named test project, never the dev project `collabdocs`. When piping `node --test`, use `--test-reporter=spec` (piped output is TAP otherwise).

Last full run (W4, `DEPLOY_SOURCE=worktree npm test` on `a5a3d89`, 2026-11-24, exit 0, no failure, skip or todo):

| Group | Tests (floor) | Time |
|---|---|---|
| unit | 227 (227) | 0.9 s |
| docs | 18 (18) | 0.1 s |
| api | 99 (99) | 71.5 s |
| load | 3 (3) | 349.2 s |
| stack | 38 (38) | 984.6 s |
| **total** | 385 | **about 1,406 s (23.4 min)** |

The W5 commit adds only this file, the status line and the diagram note in `architecture-decisions.md`; unit and docs were run before it, the full run was not repeated (documents only, T.2 proves no runtime change).
