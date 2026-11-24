# Phase 6 plan: capstone analysis

**Status: approved by the Software Architect on 2026-11-24.** Execution (W1-W5) is done in a new session from this file, `architecture-decisions.md` (Phase 6 section, P6-D1 to P6-D7) and `HowToWork.md`. No chat history is needed. Nothing here is a new decision: every decision cited is in the log.

Rules that still apply in execution (from `HowToWork.md`): no architecture decision without the architect; stage by explicit path; show `git status` and `git diff --cached --stat` before every commit and wait for the architect's go-ahead; never print `.env` values or run `docker compose config`; tests only on isolated test stacks; clean up only with `docker compose -p <test project> down`.

## 0. The worksheet in brief (the source of truth for the deliverables)

Phase 6 is the capstone and is analysis only. Deliverables:
- `adrs/NNNN-short-name.md`: one ADR per material decision of Phases 1-5, each with **Context / Decision / Alternatives Considered / Consequences**. **Done:** `adrs/0001`-`0013`, committed in `68bf059`.
- `scaling-roadmap.md`: progressive stages (MVP -> 10K -> 100K -> 1M), for each: what breaks first (a concrete break point), what changes architecturally, rough cost.
- `phase6-analysis.md`: five analyses (pattern recognition with a code-level diagram; CQRS; Event Sourcing; microservices; modular monolith closed by pick-one or pick-never), grounded in this codebase (file and class names, phase decisions).
- Optional PoC on a branch: **not done** (P6-D7, pick-never). AC4 does not apply.

Acceptance criteria (also in the log, Phase 6 Context): AC1 ADR portfolio with substantive content and real alternatives; AC2 roadmap with stages, break points, changes, rough cost; AC3 analysis covers all five analyses, grounded in the code; AC4 PoC (only if attempted); AC5 all Phase 1-5 tests still pass.
Constraints: no rewrites (the optional PoC is the only code change the worksheet permits; the Phase 6 test files are a recorded exception, P6-D1); ADRs reflect decisions actually made; no regression.
AC1-AC3 are checked by tests for **structure only**; content quality is judged by a fresh reviewer (section 2).

## 1. Decisions this plan relies on (all in `architecture-decisions.md`)

| Id | What | Status |
|---|---|---|
| P6-D1 | Test baseline: the P5-D6 guard stays at `91fe0fd`, unedited; Phase 6 adds only new `tests/docs/` files; every test file that existed at `ca42573` stays unchanged except `tests/test-counts.json`, whose floors only rise | final |
| P6-D2 | `tests/docs/phase6-no-runtime-change.test.js` (paths and five mutation checks below); unit + docs before each commit; one full run at the end; `npm test` unchanged | final |
| P6-D3 | ADRs are a view of the log, past decisions only; the log wins on disagreement; Phase 6 verdicts go into `phase6-analysis.md` and the log, not new ADRs | final |
| P6-D4 | The code-level diagram is generated from the import matrix in `tests/unit/layers.test.js`; it shows allowed imports, not runtime calls through ports | final |
| P6-D5 | Roadmap inputs: stages in concurrent users; cost method C (section 4); history storage from P4-D4 plus an 8-hour assumption; the 10K pool note | final |
| P6-D6 | CQRS later, list/search only; Event Sourcing no; at most 3 services (documents incl. revisions, real-time, identity), real-time first, identity last; primary trigger team/deploy contention, secondary load | final |
| P6-D7 | Modular monolith, 3 modules (documents incl. history, live, identity), enforced later by a cross-module rule in `layers.test.js`; pick-never Event Sourcing; no PoC | final |
| Known gap | U15 `checkLiveAccess` (`src/application/realtime.js`) calls `AccessLevel.allows`, while `src/domain/access-level.js` says `Document.can()` is the only reader. Recorded only; no code change | log, "Known gaps found in Phase 6" |

## 2. Deliverables and the order of writing

Each step is one commit. Before each commit: `npm run test:unit` and `npm run test:docs`; the full run is skipped (documents and tests only; T.2 proves no runtime change), except W4. After each commit: `node --test tests/stack/clean-checkout.test.js` and `DEPLOY_SOURCE=clone node --test tests/stack/deploy.test.js`, reported. Nothing is committed without the architect's go-ahead.

| Step | Deliverable | Why this order |
|---|---|---|
| **W1** | T.2 and T.1 (section 3), `adrs/README.md` (ADR index and "Left out" table, section 6), docs floor raised | Checks first: T.2 guards every later commit; T.1 closes AC1's structure now that all 13 ADRs exist |
| **W2** | `scaling-roadmap.md` with `tests/docs/phase6-roadmap.test.js` | The analyses' triggers point to roadmap stages, so the stages exist first |
| **W3** | `phase6-analysis.md` with `tests/docs/phase6-analysis.test.js`: one heading per checklist item 1.1-5.4 (section 5), the code-level diagram (1.5, P6-D4), the vote table (section 7), the appendix, the findings | Depends on W2 for stage references |
| **W4** | T.3: one full `DEPLOY_SOURCE=worktree npm test` (about 24 min; run in the background) | Last, on the final content (P6-D2) |
| **W5** | Closing items (section 8) | Sequential Pipeline: diagram approved, then the summary |

**Fresh reviewer (approved):** before the W2 commit and before the W3 commit, a subagent reads the deliverable with only the worksheet summary in section 0, the checklist in section 5, the code and the ADRs, and **not** the executing session's conclusions. It reports factual errors, claims not grounded in the code or the log, and checklist items answered thinly. Its findings go to the architect before the commit.

**Appendix of `phase6-analysis.md` (approved, option A):** one paragraph each, verdict and trigger only, citing ADRs 0009 and 0012, for the three items `phase5-summary.md` section 5 marks "Phase 6 analysis only": rate limiting / CORS; a `level` on `GET /api/docs`; the `{ code, requestId }` error envelope.

**Findings to include in W3 and the summary:** the U15 third reader of the access rule (above); read p95 < 200 ms is asserted only at 100 writes/s, the 400 writes/s run is report-only (`tests/load/load.test.js` lines 3-4 and 441-442).

## 3. The tests/docs checks

### 3.1 T.2: `tests/docs/phase6-no-runtime-change.test.js` (P6-D2)
- `git diff --name-only ca42573` plus `git ls-files --others` (no `--exclude-standard`: the parent repo's `.gitignore` starts with `*`, so with it a new file under `src/` would be hidden) over `src/`, `public/`, `server.js`, `scripts/`, `db/`, `nginx/`, `monitoring/`, `docker-compose.yml`, `Dockerfile`, `.dockerignore`, `.env.example`, `package.json`, `package-lock.json`: both empty.
- Every test file that existed at `ca42573` is unchanged (`--diff-filter=DMRT`), except `tests/test-counts.json`, whose every floor is >= its value at `ca42573` (unit 227, docs 2, api 99, load 3, stack 38).
- A clear failure message when `ca42573` is not in the history (shallow clone).
- Mutation checks, by hand once, each must fail the test, all restored: (1) a `src/` file changed; (2) `tests/fakes/test-app.js` changed; (3) a new untracked file in `src/`; (4) a prior test file deleted; (5) a floor lowered.

### 3.2 T.1: `tests/docs/phase6-adrs.test.js` (structure only)
1. **File names:** every file in `adrs/` except `README.md` matches `NNNN-kebab-slug.md`, numbered from 0001 with no gap.
2. **Headings:** each ADR has exactly `## Context`, `## Decision`, `## Alternatives Considered`, `## Consequences`, in that order, each non-empty.
3. **Cited paths exist:** every backticked repo path (contains `/` or ends in a known extension) in the ADRs exists in the repo.
4. **Cited decision ids exist:** every id named in an ADR's "Source in the log" line (`P0-1`, `P2-D3b`, `Item 7`, ...) appears as a decision heading or labelled item in `architecture-decisions.md`.
5. **Every log decision is accounted for:** every decision heading of Phases 0-5 and the side tasks (UI-D*, SRC-D1, DEL-1) appears in some ADR's source line or in the "Left out" table of `adrs/README.md` with a one-line reason. Phase 6 decisions are excluded (P6-D3).
- Mutation checks, by hand, each must fail, all restored: rename an ADR off-pattern; delete a heading; cite a missing path; cite an unknown decision id; remove one row from the "Left out" table.

### 3.3 Checks added with each document (new files; no Phase 6 test file is ever edited)
- **W2, `tests/docs/phase6-roadmap.test.js`:** `scaling-roadmap.md` exists; at least three stages (R.1); each stage has a break point with a number, an architectural change and a cost line (R.2-R.4); every line with a `$` figure or a unit cost names a source URL, a log id, or the word "assumption" (P6-D5).
- **W3, `tests/docs/phase6-analysis.test.js`:** `phase6-analysis.md` exists; one heading per checklist item 1.1-5.4 (AC3 coverage); every backticked repo path exists; the code-level diagram block is present; **each Analysis 2-4 trigger names a roadmap stage or a named metric** (for example the 409 metric, read p95 in the 400 writes/s report, DB CPU) (R.5).
- Mutation checks by hand for each (remove a heading, cite a missing path, drop the source from a cost line, remove the stage/metric from a trigger); each must fail, all restored.

### 3.4 Counts
`tests/test-counts.json`: the docs floor rises in W1, W2 and W3 to the new docs total each time; never down. Other floors unchanged.

### 3.5 T.3: the final full run
One `DEPLOY_SOURCE=worktree npm test` after W3 is committed and before the summary commit. Expected: every group at or above its floor, no failure, skip or todo. A failure is investigated first; if it comes from a floating image tag (P6-D2 Tradeoff), it is reported to the architect, not patched in Phase 6.

## 4. Scaling roadmap inputs (P6-D5)

**Cost reference:** AWS EC2 on-demand, **m7i.xlarge** (4 vCPU, 16 GiB), region us-east-1 (US East, N. Virginia), Linux: **$0.2016 per hour**. Source: https://aws.amazon.com/ec2/pricing/on-demand/ (On-Demand Plans table), fetched 2026-11-24. **1 unit = $0.2016 x 730 h = about $147 per month** (assumption: 730 hours per month; compute only, no EBS, data transfer or managed services). Every other compute cost is expressed in units of this one price; nothing else is priced (architect's instruction). WorkOS: free up to 1M MAU, $2,500/month per extra million (log, P2-E1 cost line, source workos.com/pricing as recorded there; assumption MAU = registered users).

Numbers from the log (P1 sizing: 0.2 writes/s per concurrent user, peak x2, 20 KB documents, 10 registered per concurrent, 5 documents per user; Phase 2: 1.5 sockets per concurrent user, 10 deltas/s per typist):

| | MVP | 10K | 100K | 1M |
|---|---|---|---|---|
| Concurrent users | 1,000 (P1) | 10,000 (NFR4 10x) | 100,000 (year-1 target) | 1,000,000 (assumption, extrapolated) |
| Registered users | 10K | 100K | 1M | 10M |
| Peak writes/s | 400 | 4,000 | 40,000 | 400,000 |
| Peak PUT ingress (x 20 KB) | 8 MB/s | 80 MB/s | 800 MB/s | 8 GB/s |
| Open sockets | 1,500 | 15,000 | 150,000 | 1.5M |
| Delta messages/s (typists x 10) | 4,000 | 40,000 | 400,000 | 4M |
| Document storage | 1 GB | 10 GB | 100 GB | 1 TB |
| History per year, upper bound (P4-D4 4a: 24 h typing, no retention) | 0.2 TB (time rule), 0.4 TB (saver rule) | 2 / 4 TB | 20 / 40 TB (scaled, assumption) | 200 / 400 TB (scaled, assumption) |
| History per year, 8 active hours a day (assumption) | about 70 GB | about 0.7 TB | about 7 TB | about 70 TB |
| WorkOS | $0 | $0 | $0 | $22,500/month |

Break points and changes (draft, to be written in W2):
- **MVP:** today's single host, 2 replicas; write p95 measured 10.6 ms at 400 writes/s (P5-D4 measurement). Nothing breaks.
- **10K:** the DB pool, 2 replicas x 20 = 40 connections; Little's law 4,000 writes/s x 10.6 ms = about 42 writes in flight. **The 10.6 ms was measured at 400 writes/s; at 4,000 the service time is likely longer, so the limit is reached earlier.** Also one host's NIC (80 MB/s, about 640 Mbit/s). Changes: multi-host (ADR 0002 trigger), PgBouncer, an external load balancer.
- **100K:** one Postgres primary at 40,000 full-text writes/s. Changes: real-time extracted (P6-D6), list projection (CQRS trigger), history to object storage, partition by document id.
- **1M:** full-text saves at 8 GB/s cannot be stored. Changes: delta/op persistence (CRDT/OT, which reopens Event Sourcing per P6-D6), sharding, multi-region. Order of magnitude only.

## 5. Coverage checklist (approved 2026-11-24; each item is one heading in `phase6-analysis.md`)

**Analysis 1. Pattern recognition**
| # | Question | Grounded in |
|---|---|---|
| 1.1 | Every pattern used: where in the code (file/class) | the import matrix, `src/` tree |
| 1.2 | Which phase introduced it | the log, ADRs 0001-0013 |
| 1.3 | What problem it solves | each ADR's Context |
| 1.4 | Applied explicitly or recognized afterwards | the log (named in the decision text = explicit) |
| 1.5 | Code-level diagram: layers, boundaries, dependencies (P6-D4) | `tests/unit/layers.test.js` matrix, next to the deployment diagram |

**Analysis 2. CQRS**
| # | Question | Grounded in |
|---|---|---|
| 2.1 | What changes with separate command and query models | U1-U15 split into commands and queries; `src/application/mappers.js`; `listForUser` |
| 2.2 | Where the read model would live | Postgres, a projection table, Redis |
| 2.3 | How it stays in sync with the write model | ADR 0011 (no outbox, ids-only events) |
| 2.4 | At what scale it is worth its complexity | roadmap stages (section 4) |
| 2.5 | What problem it solves that the current architecture does not | ADR 0009 (the second copy of the read rule, two queries per save) |
| 2.6 | Is eventual consistency acceptable for a real-time editor? | ADR 0006 (R1-R6, version/409) |
| 2.7 | When it stops being acceptable | ADR 0006, ADR 0009 (revoke, `access/me`) |
| 2.8 | Verdict: now, later or never | P6-D6 |
| 2.9 | The trigger that would change the verdict | a roadmap stage or a named metric |

**Analysis 3. Event Sourcing**
| # | Question | Grounded in |
|---|---|---|
| 3.1 | Snapshots vs ES: storage size | ADR 0010 math (0.4 TB/yr MVP); ADR 0006 delta sizes |
| 3.2 | Query performance | `revisions.get` vs a replay |
| 3.3 | Audit-trail completeness | ADR 0010 "states between triggers"; ADR 0011 events not stored |
| 3.4 | Implementation complexity | ADR 0011 (no event id, no schema version, no store) |
| 3.5 | Cost of replay at many events per second | P2-D3b: 4,000 deltas/s at MVP peak |
| 3.6 | How snapshots mitigate it | ADR 0010 |
| 3.7 | Does ES make OT or CRDT easier or harder? | ADR 0006 (CRDT trigger, no sequencer) |
| 3.8 | "3 pm last Tuesday": ES vs snapshots | ADR 0010 (nearest revision, <= 10 min) |
| 3.9 | Verdict: adopt or not | P6-D6 |
| 3.10 | Justified by trade-offs grounded in edit volume | P1 sizing: 200 saves/s average; 400 typists x 10 deltas/s |

**Analysis 4. Microservices** (the worksheet's seven questions; 4.7 is a sub-part of its fifth)
| # | Question | Grounded in |
|---|---|---|
| 4.1 | Services to extract: boundary, data ownership, API contract for each | `src/application/` files, ADR 0009 aggregate, AuthService |
| 4.2 | Which first, and on what criterion | ADRs 0004, 0005; P6-D6 |
| 4.3 | Sync or async for each cross-service interaction, justified | ADR 0011 map, ADR 0005 fan-out |
| 4.4 | Trace one flow that is in-process today, split across services | U10 remove collaborator -> outbox -> broker -> idempotent consumer, sweep as backstop (P6-D6) |
| 4.5 | How consistency is preserved | ADR 0003 one statement; ADR 0011 outbox trigger |
| 4.6 | New infrastructure: discovery, gateway, tracing, broker | ADR 0007 (no tracing), ADR 0002 |
| 4.7 | Conway's Law: do 6 teams' boundaries match the services? | P6-D6 (one squad per service plus platform and client/UX) |
| 4.8 | Scale where it pays off: users, team size, deploy cadence | roadmap stages; 30-40 developers; P6-D6 triggers, user counts and 2.5 runs/hour marked as assumptions |

**Analysis 5. Modular monolith and a closing choice**
| # | Question | Grounded in |
|---|---|---|
| 5.1 | What the modules would be | P6-D7 |
| 5.2 | How that differs from "having folders" | `tests/unit/layers.test.js` (layers today, not modules) |
| 5.3 | Useful step toward microservices, or the same thing with stricter rules? | Analysis 4, P6-D7 |
| 5.4 | Pick-one (a PoC branch) or pick-never (a detailed why) | P6-D7: pick-never Event Sourcing |

**Roadmap items:** R.1 at least three stages; R.2 per stage a concrete break point with its number; R.3 per stage the architectural change; R.4 per stage rough cost, every figure with its source or a stated assumption; R.5 each Analysis 2-4 trigger points to a roadmap stage or a named metric.

## 6. `adrs/README.md` (W1): the ADR index and the "Left out" table

- **Index:** one row per ADR, its title and its source ids. The authority is each ADR's "Source in the log" line; copy from there, do not re-derive.
- **Left out:** every Phase 0-5 and side-task decision heading in the log that no ADR cites, with a one-line reason. Build it by listing the decision headings and subtracting the ids cited by the ADRs; use the reasons below (from the inventory approved under P6-D3). If an id appears in neither list, stop and ask the architect.

| Decision | Reason |
|---|---|
| P0-3 UUID regex | An input check; survives as `src/web/ids.js`, no real alternative |
| P0-7 title fixed after creation | Product scope, not architecture |
| Item 6 Phase 0 data migration (removed) | There was no data, so it shaped nothing |
| Item 9 `backup.sh --check` | Implementation detail of the backup health check |
| P2-S1 delete ownerless rows | A one-off migration on empty data; not carried into an ADR |
| P2-S4 diagram label fix | Documentation |
| P2-S6 items deferred at the end of 2a | Housekeeping; its one material point (sessions excluded from backups) is a line in ADR 0002 |
| P2-S9 verification choices V0-V5 | Process and documentation; not carried into an ADR |
| P2-E10 sub-phase 2e plan | Process; not carried into an ADR |
| P2-S11, P2-S12 (wipe script), P2-S13 | Implementation findings and process; superseded / not carried into an ADR |
| P3-S3 (paired edit-path measurement), P3-S4 | Implementation evidence; the paired-run method is cited in ADR 0013 |
| UI-D1, UI-D2, UI-D3, UI-D4 | Styling with no architectural consequence; recorded in `design-standards.md` |
| DEL-1 Delete button placement | UI placement; the server rule (owner-only delete) is in ADR 0009 |

Partial inclusions (the decision is cited, only part of it is carried): P2-S5 (only the login rate limit, ADR 0004), P2-S7, P2-S8, P3-S1 (only the parts named in ADRs 0005 and 0007). These count as cited for T.1 check 5.

## 7. Three-perspective vote (input to W3, `phase6-analysis.md`)

Three independent runs (A operations and cost, B domain and DDD, C skeptical interviewer), each given the code, the 13 ADRs and the checklist, not the agent's recommendation. Agreement:

| Item | Result |
|---|---|
| CQRS | 3-0 not now; same-transaction projection first; only the list and the revision list may lag; body, version, join, `access/me` strongly consistent |
| Event Sourcing | 3-0 no; deltas unordered and not authoritative; per-save events about 346 GB/day (assumption: full text, MVP 200 saves/s); reopen on a CRDT forced by the 409 metric or a save-exact history requirement |
| Services | 3-0 three services; documents and revisions never split; real-time first (loads no data, effects already best-effort) |
| Traced flow | 3-0 remove collaborator -> outbox -> broker -> idempotent consumer, sweep as backstop; B adds that `saved` needs `sha256(content)`, so the event carries the hash or real-time reads it back |
| Pay-off trigger | **Disagree:** A deploy contention (1,409 s full run, about 2.5 runs/hour, assumption); B team and load (3+ squads in `src/application/`, about 4,000 typists, assumption); C load first (about 10,000 concurrent, assumption). Resolved in P6-D6: team primary, load secondary |
| Conway | agree "not 6 services"; layouts differ; resolved in P6-D6 |
| Modular monolith | 3-0 yes; modules 2-1 for three (B proposed a separate history module, rejected because of the one-statement save, P4-D5 5a) |
| 5.4 | 3-0 pick-never Event Sourcing |

Not verified in code and to be marked as assumptions in W3: the 40-connection Little's-law figure, 52 GB/day of deltas, every pay-off user count, 2.5 runs/hour.

## 8. Architecture diagram and closing items (W5)

**Target diagram: unchanged.** Phase 6 adds no component, connection or layer (T.2 proves it). The only edit to the cumulative diagram section of `architecture-decisions.md` is one line under "Current state", with no new `classDef` and no node change:

> **Phase 6 (2026-11-24): nothing new in Phase 6.** Phase 6 is analysis only (ADRs, scaling roadmap, pattern analyses); the as-built Phase 0-5 diagram below is the current system. Checked by `tests/docs/phase6-no-runtime-change.test.js` against `ca42573`.

The code-level diagram (P6-D4) lives in `phase6-analysis.md` section 1.5.

Closing items, in order:
1. **As-built diagram:** add the note (wording as built), confirm the diagram still parses with Mermaid 10.9.1 (render from the scratchpad, never a preview server on the project folder), show it to the architect for approval.
2. **Log:** the Phase 6 status line in `architecture-decisions.md` (commits, "finished").
3. **`phase6-summary.md`** (only after item 1 is approved): AC1-AC5 and their proof; P6-D1 to P6-D7; status per deliverable; proven vs assumed (the roadmap is estimates); known gaps (U15 third reader; read p95 asserted only at 100 writes/s; the carried items and their appendix verdicts; the open items TLS, own Google OAuth client, P2-E8, `scripts/workos-hash.js`); what stays stable; how to run the tests. It references `architecture-decisions.md` and the diagram.
4. Commit after the architect's go-ahead, then the clean-checkout and clone-mode tests.

## 9. Out of scope
- Any change to runtime code, prior tests, `package.json` scripts or the runner.
- A PoC branch (P6-D7).
- TLS, our own Google OAuth client, P2-E8, `scripts/workos-hash.js`.
- Fixing the U15 third reader (known gap only).
- Confirming the remaining DRAFT fields of earlier phases (the group B leftovers) is the architect's call, not an execution step.
