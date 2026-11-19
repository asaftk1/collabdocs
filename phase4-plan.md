# Phase 4 plan (APPROVED by the architect on 2026-11-19; implementation not started)

Phase 4 = the domain layer: business rules in pure domain objects, sharing, revision history, domain events.
Inputs: the Phase 4 worksheet, `phase3-summary.md`, `architecture-decisions.md`, the code at `d651e63`.
Approved decisions will be recorded only in `architecture-decisions.md` (Phase 4 section); this file is the working plan.

## 0. Approved so far (2026-11-19)
- The first step: three independent proposals, compared here, then Decision 1 alone to the architect.
- The decision order: 1 language, 2 entities/VOs, 3 permissions, 4 versioning/conflict, 5 aggregates, 6 events, then 7a-7d.
- Decision 7 split into 7a (domain folder and import rule), 7b (storage port, schema 005, existing documents), 7c (routes, contract changes, UI scope), 7d (prior tests and the AC4 guard), each with its own 5-field record.
- Must be covered: 403 vs 404 and its place in the status order; open sockets on revoke or downgrade; domain errors to HTTP without the domain importing `src/errors.js`; the race between the permission check and the write; P0-7 as an explicit option inside Decision 3.
- The full `npm test` run with per-group timing (results in section 5).

Since then: all ten Phase 4 decisions (P4-D1 to P4-D7d) are final in `architecture-decisions.md`, and the plan in sections 6-8 was approved on 2026-11-19 with one change (a full run at the end of every sub-phase from 4b on). Implementation starts in a fresh session from `phase4-handoff.md`.

## 1. How this plan was made
Three independent proposals, each from the worksheet, the Phase 3 baseline and the code only, none seeing the others:
- **A, product and collaboration** (a B2C product owner: real co-editing, understandable sharing and history, no lost work);
- **B, domain purity and testability** (a DDD practitioner: invariants, aggregate boundaries, one permission answer, plain-value tests);
- **C, minimalism and performance** (a YAGNI engineer: the smallest model, the fewest contract changes, math on the hot path).

Votes below are A / B / C. Where they disagree, the recommendation states which side it takes and why; the architect decides.

## 2. Facts the proposals found in the code (checked by hand on 2026-11-19)
| Fact | Where | Consequence |
|---|---|---|
| The document shape and list entry keys are asserted exactly | `tests/api/crud.test.js:24`, `:54` | No field (e.g. `role`, `shared`) can be added to either without editing a frozen test |
| The editor test's fake DOM returns only `title`, `content`, `banners` | `tests/helpers/editor.js:142` | New `doc.html` code that looks up other element ids gets `undefined` in the frozen UI tests; it must tolerate that, or the UI goes elsewhere (7c) |
| `wipe-data.sh` runs `TRUNCATE documents, sessions, users` | `scripts/wipe-data.sh:48` | Fails once new tables reference those tables; the frozen `tests/stack/wipe.test.js` would fail. The script must list the new tables (7b) |
| `owner_id` is NOT NULL since 002, and the 2e-3 wipe removed old data | `db/migrations/002_auth.sql:23`, P2-E13 | No ownerless documents exist (7b) |
| `route()` turns every non-`AppError` into a 503 | `src/http/middleware/error-mapper.js:9-15` | Domain errors must be recognized there, or they become storage outages (7c) |
| No prior test grants access to a second user | `tests/api/ownership.test.js`, `realtime-*.test.js` | All three expect the Phase 1-2 files to pass unchanged; to be proven by the full run (7d) |

## 3. Comparison per decision

### D1 Ubiquitous language
| Point | A | B | C |
|---|---|---|---|
| History concept named **Revision**; `version` keeps meaning the save counter (contract field, 409 rule) | yes | yes | yes |
| "Version" banned as a domain word for history | yes | yes | yes |
| Terms | Document, Owner, Collaborator, Access level, Share, Revision, Restore, Save conflict | Document, Owner, Collaborator, Access level, Edit, Revision, Restore, Save number (`version`) | Document, Owner, Collaborator, Access level, Revision, Restore, Save |

Unanimous on the core six (Document, Owner, Collaborator, Access level, Revision, Restore) and on the collision rule. They differ only in the last one or two terms. Options for the architect are in section 4.

### D2 Entities vs value objects
| Term | A | B | C | Majority |
|---|---|---|---|---|
| Document | entity, root | entity, root | entity, root | 3-0 |
| Collaborator (grant: user + level) | value object | entity inside the aggregate | value object | VO 2-1 |
| Access level | VO (enum + table) | VO | VO | 3-0 |
| Revision | entity (immutable) | VO (immutable) | VO (immutable) | VO 2-1 |
| Title | VO | VO | plain string checked in the constructor | VO 2-1 |
| Behaviour style | rich aggregate | rich aggregate | rich aggregate | 3-0 (anemic + policy service rejected by all) |

Common methods: `Document.create`, `can(userId, action)` with `canRead/canEdit/canShare/canRestore/canDelete` aliases, `edit/save(userId, content, baseVersion, now)`, `share/addCollaborator`, `unshare/removeCollaborator`, `restore`, `delete`, `pullEvents`. Time and ids are passed in as values (all three).

### D3 Permission model
| Point | A | B | C |
|---|---|---|---|
| Levels | Owner, Editor, **Viewer** | Owner, Editor, **Viewer** | Owner, Editor |
| Who grants | owner only | owner only | owner only |
| Grantable levels | Editor, Viewer | Editor, Viewer | Editor |
| Owner as collaborator | domain error (400) | domain error | domain error (400) |
| Re-grant an existing collaborator | replace the level, no event if same | replace (idempotent) | no-op (only one level exists) |
| A collaborator removes themselves ("leave") | yes | no (owner only) | yes |
| Restore | Owner, Editor | Owner, Editor | Owner, Editor |
| Viewer sees history | no (may hold text the owner removed) | yes | n/a |
| Collaborator cap | 50 | 50 | 50 |
| Share target | existing account by email | existing account by email | existing account by email |
| Member lacking the right | 403 | 403 | 403 |
| Non-member | 404 (C3 unchanged) | 404 | 404 |
| P0-7 | keep (rename = first product follow-up) | keep | keep |

Agreement: owner-only granting, 403 for members and 404 for non-members, cap 50, share by email of an existing account (accepts the email-enumeration risk already accepted in P2-D2b), keep P0-7 as the recommendation with rename presented as an option.
Disagreement: **Viewer level** (2-1 for), **leave** (2-1 for), **viewer access to history** (A vs B).
Status order proposed by all three: `401 -> 503 -> 401 -> 400 -> 404 (not a member) -> 403 (member without the right) -> 409 -> 503`.

### D4 Versioning and conflict
| Point | A | B | C |
|---|---|---|---|
| What a revision is | time checkpoint: the first save at least 10 min after the last revision | same | same |
| Every-save option | rejected: 400 rows/s, about 690 GB/day at peak | rejected: about 345 GB/day, about 126 TB/year | rejected: 346 GB/day, 600x the checkpoint |
| Checkpoint growth (upper bound, 200 average typists all day, 20 KB) | about 576 MB/day, 210 GB/year MVP, 2 TB/year 10x | about 0.58 GB/day, 0.2 TB/year MVP, 2 TB/year 10x | 576 MB/day MVP, about 1 TB/year 10x after compression |
| Restore records the current text first if it is not already a revision | yes | yes | yes |
| Restore records `restoredFrom` and who did it | yes | yes | yes |
| Restore can be undone (restore the "before" revision) | yes | yes | yes |
| Restore checks the client's `version` (409 if stale) | not stated | **no** (server uses the loaded version) | **yes** |
| Domain conflict position | keep P2-D3b (stale write rejected, 409) | keep P2-D3b | keep P2-D3b |
| CRDT | deferred: measure the 409 rate first | deferred | deferred |
| Client fix for clean tabs after a restore | **R6b**: a clean tab re-reads on an unknown `saved` hash | noted as a risk, deferred to Phase 5 | not mentioned |

Unanimous: 10-minute checkpoint, non-destructive restore with a "before" revision, keep P2-D3b and defer CRDT.
Disagreement: does restore carry the client's `version`; does a clean tab learn about a restore (R6b).
**Important for AC4:** with P2-D3b kept, two users typing at the same moment still diverge and one gets a 409, as two tabs do today. AC4 is met for live co-editing that takes turns; the architect must accept that reading, or choose CRDT.

### D5 Aggregate boundaries
Unanimous (3-0): root **Document**; inside: title, content, `version`, owner, the collaborator grants (at most 50) and the revision head (last number, its time, the `version` it captured); outside: revision rows (append-only, by document id and number, written in the same statement as the root but never loaded with it) and users (by id). Rejected by all: grants as their own aggregate (breaks FR4), all revisions inside (unbounded load).

### D6 Domain events
Unanimous: events collected on the aggregate, taken with `pullEvents()`, frozen plain objects; handlers do not consume them in Phase 4. Lists differ only in names: created, edited, collaborator added / level changed / removed, restored, deleted.

### D7a Domain folder and import rule
| Point | A | B | C |
|---|---|---|---|
| Folder | `src/domain/` (5 files) | `src/domain/` (5 files) | `src/domain/` (2 files) |
| Rule | only relative requires inside `src/domain/`, no `node:` | same | same |
| Where the test lives | new `tests/unit/domain-imports.test.js` | extend `architecture.test.js` (+ "routes contain no permission words" check for AC3) | extend `architecture.test.js` |

### D7b Storage port, schema 005, existing documents
Unanimous: `documents.load(id)` (row + grants + revision head, one query); a list of owned-or-shared documents; `updateWhere(..., revisions)` inserting revisions in the same statement only when the row was updated; grant add/remove; revision list (no content) and get; `users.findByEmail`; migration 005 with a grants table and a revisions table, cascading on document delete; backfill revision 1 for every existing document; add the new tables to `wipe-data.sh`. Cost: one extra primary-key read per PUT (about 1 ms; 800 queries/s at MVP peak, 8,000 at 10x).
Disagreement, the **race between the permission check and the write**:
- A and C: accept the window (about one round trip); the save was allowed when checked.
- B: an `access_rev` column bumped on every grant change and added to the write condition; a revoked writer's save fails, the handler reloads and answers 404/403. No extra round trip, one retry path.

### D7c Routes, contract changes, UI
Unanimous: existing shapes unchanged; list and GET include shared documents; 403 for members without the right; title over 200 characters gets 400; collaborator routes; revision list/get; `POST .../revisions/:n/restore`; `DomainError` with a code in `src/domain/errors.js`, recognized by `route()` and mapped to 400/403/404/409 in `error-mapper.js` (the web layer imports the domain, never the reverse; existing error texts kept byte-identical).
Disagreements:
- **Open socket on revoke/downgrade:** A: every socket in a `user:<id>` room, `socketsLeave` from the document room plus a new `access_changed` message; level cached on the connection, `onEdit` checks it. B: disconnect that user's sockets in that document, rejoin decides again; level on the connection. C: `socketsLeave` only (two levels, no downgrade case).
- **UI:** A: panels in `doc.html` (must tolerate the frozen fake DOM). B: a new `share.html` page, `doc.html` untouched. C: panels in `doc.html`.

### D7d Prior tests and the AC4 guard
Unanimous: change no frozen file; keep the guard and its `296990d` baseline; add new test files (allowed by the guard); Phase 3 unit and contract tests changed with review. Fallbacks if the full run disproves this: a per-file approved exception (A), or moving the baseline (rejected by all three as weakening AC7).

## 4. Decision 1 (FINAL 2026-11-19: recorded as P4-D1 in `architecture-decisions.md`; the text below is the draft it came from)

### P4-D1. Ubiquitous language
- **Choice:** eight business terms and one naming rule.

  | Term | Definition |
  |---|---|
  | Document | A titled piece of plain text that people write together. |
  | Owner | The person who created the document and decides who else may use it. |
  | Collaborator | A person the owner has given access to the document. |
  | Access level | How much a person may do with a document (the levels are Decision 3). |
  | Share | The owner gives a person an access level, changes it, or takes it away. |
  | Save | Storing your current text; it is refused if someone else saved first, and your text is kept. |
  | Revision | A recorded snapshot in the document's history, numbered 1, 2, 3, which you can view or restore. |
  | Restore | Making an earlier revision the current text again; it is recorded as a new revision and erases nothing. |

  **Naming rule:** `version` (code, API, the 409 body) always means the save counter that detects two racing saves; "Revision" always means history; the word "version" is never used for history (code, routes, tables, UI text).
- **Why:**
  - **FR1** needs one language for the domain code; these terms become the class, method and event names (`Document`, `share`, `restore`, `Revision`, ...), so a rule reads the way the product person says it.
  - **FR3** makes history a first-class concept, so it needs its own name. `version` already means the save counter in the document shape (C1-C5), the 409 body and the R1-R6 client rules; giving history the same word would make "version 7" ambiguous in every conversation, log line and test.
  - **Stability list (`phase3-summary.md` section 6):** keeping `version` for the counter changes no contract and no frozen test.
  - **Save** restates P2-D3b (first save wins, the second gets a 409 and keeps its text); it is not a new rule, only its business wording.
  - **Owner** carries no transfer rule; whether ownership can move is Decision 3.
  - All three independent proposals agreed on the six core terms and on "Revision" for history (section 3, D1).
- **Considered (DRAFT):**
  - **Option 1, business terms plus the naming rule (chosen).** Advantages: no contract change; every term is a user's word; the collision is solved by the word itself. Disadvantages: the code keeps the technical name `version` for what users call a save.
  - **Option 2, "Version" for history and rename the counter (e.g. `etag`).** Advantages: "version history" is the familiar phrase. Disadvantages: breaks the document shape, the 409 body, R1-R6 and frozen tests, for wording only.
  - **Option 3, technical vocabulary (ACL, snapshot, rollback).** Advantages: precise for engineers. Disadvantages: against the worksheet's "business voice"; users do not think in ACLs.
- **Tradeoff (DRAFT):** Given up:
  1. A purely business vocabulary: `version` stays a technical name in the code and API, because it is a contract.
  2. Two close words (`version`, Revision) kept apart only by discipline and review, not by a tool; a slip such as "restore version 3" in code or UI text is possible.
  3. The vocabulary covers only today's product: comments, teams or organizations, invitations to people without an account, and ownership transfer have no terms yet.
- **Revisit when (DRAFT):**
  - a contract change replaces or renames the save counter (for example CRDT in Decision 4 drops `version`), so the naming rule can be dropped;
  - a new product concept arrives that the eight terms cannot express (comments, teams or organizations for a B2B move under P2-D1, invitations by email, ownership transfer);
  - the UI or support shows users call history something else, so the user-facing word must change.

### Notes carried to later decisions
- **Decision 4, wording of AC4 under P2-D3b:** peers see each other's typing live (R1: a remote delta applies on a matching base); only a same-moment collision (both edit within one save window) diverges and gives the second save a 409. It is not "taking turns" in the normal case.
- Open disagreements (Viewer, leave, history for viewers, the check-to-write race, sockets on revoke or downgrade, UI page, restore carrying `version`) are brought in Decisions 2-5, not decided here.

## 5. Baseline full-run timing (start of Phase 4)
Run on 2026-11-19 at `d651e63` (committed state, plain `npm test`, test stacks only): **all groups pass, 1185 s (19.75 min) wall clock**.

| Group | Tests | Time | Share |
|---|---|---|---|
| unit | 77/77 | 0.5 s | 0% |
| docs | 2/2 | 0.1 s | 0% |
| test stack up (`compose up --build --wait`) | - | about 14 s | 1% |
| api | 89/89 | 11.7 s | 1% |
| load (own stack) | 3/3 | 348 s | 29% |
| stack | 30/30 | 804 s | 68% |
| teardown | - | 6 s | 1% |

Slowest stack tests: AC7 Postgres stopped / `HighErrorRate` 126 s, nginx login rate limit 72 s, `ReplicaDown` 38 s, hung replica 37 s, clean checkout 34 s; most others 25-33 s each (each restarts or recreates containers). P3-A's trigger ("past about 20 min") is at the line, not past it; load + stack are 97% of the time.

### 5.1 Write p95 baseline (measured in 4a, 2026-11-19; no handler changed)
Method: the frozen load test (`tests/load/load.test.js`, its own stack, load generator on the same machine), three runs of the load group: run 1 inside the 4a full run, runs 2 and 3 alone (`npm run test:load`). The figure used is **`writeLatencyMs.p95` over the whole 60 s measured window** (6,000 writes at 100/s, 24,000 at 400/s); the 10 s window figures are kept for reference only.

| Rate | Run 1 | Run 2 | Run 3 | **Median** | Range |
|---|---|---|---|---|---|
| 100 writes/s, 60 s p95 | 9.2 ms | 10.3 ms | 10.0 ms | **10.0 ms** | 9.2-10.3 ms |
| 400 writes/s, 60 s p95 | 14.3 ms | 10.9 ms | 11.1 ms | **11.1 ms** | 10.9-14.3 ms |
| 100/s, first 10 s / last 10 s | 10.7 / 7.3 | 10.9 / 10.3 | 9.8 / 10.0 | 10.7 / 10.0 | 9.8-10.9 / 7.3-10.3 |
| 400/s, first 10 s / last 10 s | 13.4 / 10.6 | 10.8 / 10.9 | 10.6 / 10.8 | 10.8 / 10.8 | 10.6-13.4 / 10.6-10.9 |

- All runs passed (limit 200 ms); no 409, no 5xx.
- **Noise:** one run can sit up to about 1.3x above the median (14.3 vs 11.1 ms at 400/s); the 10 s windows spread up to about 1.5x (7.3-10.9 ms). The earlier handoff figure (6.1 / 7.2 ms, rate not stated, measured on another day) is about 40% below every run here, so the machine's state between days moves the number by more than the noise within a session.
- **The 4c comparison uses the same method** (three runs, median of the 60 s `writeLatencyMs.p95` per rate). P4-D5's "roughly doubles" trigger is judged on those medians, never on one run or a 10 s window.
- **Measurement rule (architect, 2026-11-19, after 4a):**
  - **4c:** compare against this baseline with the same method. Only if the 4c median is **1.5x the baseline or more at either rate**, do paired runs in one session (three on the 4a commit `007fa97`, three on the 4c code) and judge the "doubles" trigger on that ratio.
  - **4e:** always do the paired runs (the 4a commit against the as-built code, same session); that is the final before/after.
- **4c result (2026-11-19, same method; handlers now read, then write, on every PUT, P4-D5 5b-1):**

  | Rate | Run 1 (full run) | Run 2 | Run 3 | **Median** | vs baseline |
  |---|---|---|---|---|---|
  | 100 writes/s, 60 s p95 | 9.3 ms | 9.3 ms | 9.3 ms | **9.3 ms** | 0.93x (10.0 ms) |
  | 400 writes/s, 60 s p95 | 10.6 ms | 10.4 ms | 10.4 ms | **10.4 ms** | 0.94x (11.1 ms) |

  Below 1.5x at both rates, so no paired runs (rule above). The extra read per PUT is not visible at these rates on this machine; the pool went from 10 to 20 in 4b. P4-D5's "roughly doubles" trigger is not near.
- **4e result: the final paired runs (2026-11-19, one session, alternating A/B/A/B/A/B; A = the 4a commit `007fa97` with the Phase 3 handlers, B = the as-built code at `a8518d7`; 60 s `writeLatencyMs.p95`):**

  | Rate | A runs | B runs | Median A | Median B | **B / A** |
  |---|---|---|---|---|---|
  | 100 writes/s | 9.4, 7.6, 7.6 ms | 9.3, 9.4, 9.3 ms | 7.6 ms | 9.3 ms | **1.22x** |
  | 400 writes/s | 6.6, 6.7, 6.6 ms | 10.2, 10.7, 10.5 ms | 6.6 ms | 10.5 ms | **1.59x** |

  - **P4-D5's "roughly doubles" trigger (5b-2) has not fired** (1.22x and 1.59x, both under 2x; all runs far under the 200 ms limit).
  - **The cost is real at 400/s:** about +60% write p95 (+3.9 ms); at 100/s it is +1.7 ms. The cause is likely the read before every PUT (P4-D5 5b-1); not measured on its own.
  - **Lesson about method:** the 4c comparison against the 5.1 baseline said 0.94x, because the 4a code measured 11.1 ms (400/s) in the 5.1 session and 6.6 ms in this one: drift between sessions is larger than the Phase 4 effect. Only the same-session paired runs measure the change; the 4c rule ("paired runs only at 1.5x or more against 5.1") would have missed it. Future before/after measurements should always be paired.

## 4b. Decision 2 (FINAL 2026-11-19: recorded as P4-D2 in `architecture-decisions.md`)

### Architect's points before the record
1. **Existing titles vs the new limit.** Measured on the dev database (read-only count, 2026-11-19): 1 document, longest title 4 characters, 0 over 200. Options: (i) check on create only, load skips the rule (two construction paths; AC2 hole); (ii) one construction path for create and load, plus a migration-005 pre-check and a database CHECK (recommended); (iii) grandfather old titles with a flag (two rules forever); (iv) no length limit, only non-empty (AC2 still met, but unbounded titles reach every list response). Where settled: the rule's placement here (P4-D2); the number 200 and the new 400 in P4-D7c; the migration and CHECK in P4-D7b.
2. **Collaborator cap:** written as "the cap from P4-D3"; the number comes in P4-D3.
3. **Revision:** entity outside the Document aggregate; whether it is its own (append-only) aggregate is P4-D5.
4. **Version limit:** Phase 2/3 answers at `version` 2147483647 (404 missing or not a member, 409 stale, 503 at the limit, no write tried) are kept by option (c) below.

### Carried to P4-D7b / P4-D7c (from P4-D2 Tradeoff 1)
- List design: L1 a summary query, no Documents built (proposed by all three); L2 build Documents and filter with `can` (one bad row fails the list); L3 L2 with per-entry skip and an error log.
- A load-time invariant failure is not the client's fault: its HTTP answer (not 400) is settled in P4-D7c.
- P3-A: bring it back with the per-group table when Phase 4's new stack tests push the full run past 20 min.

## 4c. Decision 3 (FINAL 2026-11-19: recorded as P4-D3 in `architecture-decisions.md`)
Draft record shown in chat on 2026-11-19; it is written to `architecture-decisions.md` as P4-D3 after the explain-back.
Carried to P4-D7c: share-route enumeration mitigations (e.g. rate limit); the client rule for 403 (level lowered) and 404 (access removed) on an open document (today `public/doc.html:312` shows `alert('Save failed (403)')` and keeps the draft).
Carried to P4-D4: whether deleting a document deletes its revisions.
Carried to P4-D7b (from P4-D3 Tradeoff 3): update the README "Removing a user" runbook (owner removal deletes shared documents; collaborator removal needs the grants table to cascade and revision authorship not to block it).

## 4d. Decision 4 (FINAL 2026-11-19: recorded as P4-D4 in `architecture-decisions.md`; 4a = 2b, retention = R1)
- Approved by the architect: 4b (restore carries `version`, `before_restore` then `restore`), 4c (R6b, implementation P4-D7c), 4d (hard delete; Tradeoff names backup rotation: 24 hourly, 7 daily), 4e (keep P2-D3b, defer CRDT, 409-on-shared-documents metric in P4-D7c, honest collision wording).
- 4a pending: architect rejected "record the new text" (it captures the start of a burst). Options (1) replaced text on time, (2) plus change of saver, (2b) with a 1-minute floor (recommended), (3) both texts.
- Retention pending: R1 (no pruning, numeric trigger) recommended; pruning conflicts with FR3's "can be retrieved".
- Carried to P4-D5: whether PUT loads the content (4a needs the replaced text). Carried to P4-D7b: columns `last_saved_by`, last revision time and version on the document row; the save + revision transaction; baseline backfill saved by the owner; in-database copy alternative.

## 4e. Decision 5 (FINAL 2026-11-19: recorded as P4-D5 in `architecture-decisions.md`)
- Approved: 5a (i), 5b-1, 5c (i); 70% backup-disk threshold kept (P4-D4).
- Carried to P4-D7b: pool size (10 per replica today) and Postgres `max_connections`; uniqueness constraint on grants; the save + revision transaction; the grant-change lock.
- Carried to P4-D7c: keeping the socket's stored edit right current on downgrade or removal.

## 4f. Decision 6 (FINAL 2026-11-19: recorded as P4-D6 in `architecture-decisions.md`)
- Approved: 6a (i), 6b (seven events, `DocumentSaved`, `removedBy`), 6c (i) (ids only, never emails; no event id because no consumer needs one), 6d (i).
- Carried to Phase 5: publish only after commit (outbox), add event ids.

## 4g. Decision 7a (FINAL 2026-11-19: recorded as P4-D7a in `architecture-decisions.md`)
- Approved: 7a-1 (i), 7a-2 (i), 7a-3 (i) plus `import(` and `globalThis`, 7a-4 (i).
- Carried to P4-D7c: an unknown `level` is a domain-rule 400 (after 404 and 403), because `src/http/` may not hold level names.

## 4h. Decision 7b (FINAL 2026-11-19: recorded as P4-D7b in `architecture-decisions.md`)
- Approved: 7b-1 (i), 7b-2 L1 plus list-equals-canRead contract test, 7b-3 (schema, backfill, user deletion (i), wipe script), 7b-4 (i) plus the concurrent-share test at 49, 7b-5 (ii).
- Architect's changes: title rule identical in domain and database (code points, one explicit trim set = JS trim() set, shared test table); create and delete in the port list; RETURNING gives new values, the replaced text is a parameter; the contract test file goes to P4-D7d.
- Carried to P4-D7c: `db_pool_waiting` contract; the 200-character number. Carried to P4-D7d: `tests/contract/documents.contract.js`.

## 4i. Decision 7c (FINAL 2026-11-19: recorded as P4-D7c in `architecture-decisions.md`)
- Approved: 7c-1 to 7c-5, 7c-7 to 7c-9; 7c-6 (i) for the normal case.
- Architect's changes: delete and leave also call `disconnectFromDoc`; restore broadcasts `saved`; the `/metrics` JSON check (result: `tests/api/observability.test.js:87-89` asserts exact keys, so Prometheus only is required).
- 7c-6 with Redis down: (b) chosen (sweep re-check, `server.js:26`, `server.js:92`).

## 4j. Decision 7d (FINAL 2026-11-19: recorded as P4-D7d in `architecture-decisions.md`)
- Approved: 7d-1 (i), 7d-2 (i), 7d-3 (i), 7d-4.
- Chosen: 7d-5 (c), 7d-6 (α) recorded as an additive contract change, 7d-7 (i); dated amendment notes added to P4-D4 4c and P4-D7c.
- R9 fallback: production behaviour (P2-D3c), not needed by the frozen tests.

## 6. Phase 4 target architecture diagram (APPROVED 2026-11-19)

Cumulative: the approved Phase 3 as-built diagram (top of `architecture-decisions.md`) plus Phase 4. **Red fill = new in Phase 4; red dashed border = changed in Phase 4.** Earlier phases keep their fills (blue 0, green 1, orange 2, purple 2e, teal 3). At the end of Phase 4 this becomes the as-built diagram at the top of `architecture-decisions.md`, checked against the code.

```mermaid
flowchart TB
  user([User])
  operator([Operator])

  subgraph PRES["Presentation layer: browser"]
    login["login.html<br/>Sign in or create an account<br/>Continue with Google"]
    idx["index.html<br/>own + shared documents, create<br/>log out"]
    doc["doc.html<br/>editor, 1 s autosave, rules R1-R6<br/>+ R6b restore re-read, R7 403, R8 404<br/>+ R9 Viewer mode via access/me"]
    share["share.html<br/>owner: access list, grant,<br/>change level, remove"]
    hist["history.html<br/>Owner, Editor: revisions,<br/>view, restore"]
  end

  subgraph EXT["External identity (SaaS, HTTPS)"]
    workos["WorkOS AuthKit<br/>hosted sign-in page, users"]
    google["Google OAuth"]
  end

  subgraph EDGE["Edge layer: Docker Compose, one host"]
    nginx["nginx 1.27<br/>reverse proxy, passive failover, WebSocket<br/>rate limits: login, callback<br/>+ PUT /api/docs/*/access (429)"]
  end

  subgraph APP["Application: app1 + app2 (same image, Node 22, stateless)"]
    root["server.js: composition root<br/>builds adapters, createApp(deps)<br/>60 s sweep timer"]
    subgraph WEB["Web layer: src/app.js, src/http, src/realtime"]
      mw["Middleware pipeline 1-6<br/>6 error mapper: + DomainError code<br/>to 404 / 403 / 400 / 409 / 503 / 500"]
      routes["Route handlers: load, build Document,<br/>call domain, write (no permission rules)<br/>+ /access, /access/me, /revisions, /restore"]
      rth["Real-time handlers<br/>join asks the domain, right stored on socket<br/>Viewer edits dropped<br/>sweep: sessions + access re-check"]
    end
    subgraph DOM["Domain layer: src/domain (no imports outside, no globals)"]
      dagg["Document aggregate (root)<br/>title, content, version, owner,<br/>grants (max 50), revision summary<br/>can(), save, share, unshare, restore, delete"]
      ragg["Revision aggregate<br/>append-only, (document, number)"]
      dvo["Title, AccessLevel (value objects)<br/>7 domain events (pullEvents, not consumed)<br/>DomainError (codes)"]
    end
    subgraph PORTS["Abstraction layer: src/ports (plain data)"]
      repo["Document / Revision / Session / User<br/>repositories: load, saveContent,<br/>changeAccess, listForUser, ..."]
      gw["RealtimeGateway<br/>+ disconnectFromDoc"]
      idp["IdentityProvider"]
    end
    subgraph ADP["Adapters: src/adapters (the only library imports)"]
      pga["postgres.js<br/>pg Pool, max 20 per replica<br/>one-statement save (CTE)<br/>grant changes: FOR UPDATE"]
      sio["socketio.js<br/>rooms per document and session"]
      rfo["redis-fanout.js<br/>soft dependency"]
      wos["workos.js"]
      pma["prometheus.js<br/>+ doc_save_conflicts_total{shared}<br/>+ db_pool_waiting"]
    end
  end

  subgraph DATA["Data layer"]
    pg[("PostgreSQL 16<br/>documents + title CHECK, summary columns<br/>+ document_access, + revisions<br/>users, sessions")]
    redis[("Redis 7<br/>pub/sub only")]
  end

  subgraph OPS["Operations"]
    schema["schema (one-shot)<br/>migrations 001-005<br/>005: title pre-check, backfill"]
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
  doc -- "HTTP + cookie: /api/docs/:id, access/me<br/>WebSocket: join, edit, saved (+ restored)" --> nginx
  share -- "HTTP + cookie: /api/docs/:id/access" --> nginx
  hist -- "HTTP + cookie: /revisions, /restore" --> nginx
  nginx -- "HTTP, load-balanced" --> mw
  nginx -- "WebSocket, load-balanced" --> sio
  root -- "createApp(deps)" --> mw
  mw --> routes
  routes -- "build, call, pullEvents (tests only)" --> dagg
  rth -- "build, can()" --> dagg
  mw -- "maps DomainError codes" --> dvo
  dagg -- "creates" --> ragg
  dagg --> dvo
  routes -- "plain data" --> repo
  routes -- "saved, disconnectFromDoc" --> gw
  routes --> idp
  sio -- "events" --> rth
  rth -- "plain data" --> repo
  repo -. "implemented by" .-> pga
  gw -. "implemented by" .-> sio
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
  class login,redis,prom,am,graf,operator p2
  class workos,google p2e
  class backup,dumps p1
  class root,wos,idp,rfo p3
  class share,hist,dagg,ragg,dvo p4
  class idx,doc p0c
  class nginx,pg,schema p1c
  class wipe p2ec
  class mw,routes,rth,repo,gw,pga,sio,pma p3c
```

Checked: parses and renders with Mermaid 10.9.1 (34 nodes, 44 edges; Phase 3 as-built: 29 and 37).

**Legend and notes:**
- Red fill: new (`share.html`, `history.html`, the three domain nodes). Red dashed border on an earlier fill: changed in Phase 4 (what changed is the "+" line in the node).
- The domain is called by the web layer only (routes, real-time handlers, and the error mapper for `DomainError` codes); ports and adapters never import it (P4-D7a, P4-D7b 7b-1). The handler is the glue: load plain data, build the Document, call it, write plain data.
- `pullEvents()` is called only by the domain unit tests in Phase 4 (P4-D6 6d); the edge label says so.
- Unchanged in Phase 4: `login.html`, WorkOS and Google, `server.js` (apart from wiring), `workos.js`, `redis-fanout.js` (it carries the new disconnects as before), Redis, backup, Prometheus rules, Alertmanager, Grafana.
- Not shown (as in Phase 3): in-memory implementations, contract tests, test helpers and guards, cross-cutting `src/errors.js`, `src/log.js`, `src/ids.js`.

## 7. Test plan (APPROVED 2026-11-19)

Rules for every sub-phase: each AC has at least one automated test (P4-D7d 7d-4); every test of a risky behaviour gets a mutation check (break the code on purpose, confirm the test fails, restore); tests run on the isolated test stacks only; no frozen file changes (7d-1); every Phase 3 test change is on the allow-list with an old-claim -> new-test mapping (7d-2, 7d-3).

### 7.1 Acceptance criteria
| AC | Test (file) | Group | Mutation check |
|---|---|---|---|
| AC1 | import rule, banned globals, scan self-check (`tests/unit/domain-boundary.test.js`) | unit | add `require('node:crypto')`, `Date.now()`, `import(` to a domain file |
| AC2 | every invariant of Document, Title, Revision throws a `DomainError` (`tests/unit/domain-document.test.js`); shared title case table on Postgres (a case in `tests/contract/documents.contract.js`, via the Postgres run; replaces the separate `title-rule.contract.js`, see 8.2 point 2) | unit, stack | count `.length` instead of code points; drop the CHECK |
| AC3 | full P4-D3 rights table x every route, and the status order (`tests/api/sharing-rights.test.js`); the text check in `domain-boundary.test.js` | api, unit | put an owner check back into a handler; swap 403 and 404 in the mapper |
| AC4 | two different users (owner + Editor, fake WorkOS) co-edit live through nginx across both replicas, plus a collision that gets 409 (`tests/stack/co-edit-two-users.test.js`) | stack | relay Editor edits as if Viewer |
| AC5 | list, read, restore with `before_restore`, stale restore 409, other tabs get `saved` with `restored: true` (`tests/api/revisions.test.js`); P4-D4 2b triggers (time, change of saver, 1-min floor, never version 1, no duplicate) in domain unit tests | api, unit | record the new text instead of the replaced text; drop the `restored` flag |
| AC6 | the domain unit suite; NFR3: domain test files finish in under 1 s (`tests/unit/domain-speed.test.js`) | unit | - |
| AC7 | full `npm test`; `prior-tests-unchanged` and `phase3-tests-unchanged`; count floors and no skip/todo/only | all | edit a frozen file; add `.skip`; drop a group's glob |

### 7.2 Decisions with risky behaviour (beyond the ACs)
| Decision | Test | Group |
|---|---|---|
| P4-D5 5c (i), P4-D7b 7b-4 | two concurrent shares at 49 collaborators: exactly one succeeds; a 409 leaves no revision (contract, both implementations) | unit + stack (Postgres run) |
| P4-D7b 7b-2 | list equals exactly the `canRead` documents (contract, both implementations) | unit + stack |
| P4-D7b 7b-3 | migration 005 on a copy with a too-long title stops and changes nothing; backfill only for `version > 1`; deleting a collaborator succeeds | stack |
| P4-D7c 7c-4 | a stored row breaking an invariant answers 500, `kind="invariant"` | api |
| P4-D7c 7c-5 | share rate limit returns 429 (small burst) | stack |
| P4-D7c 7c-6 | level change, removal, leave and delete disconnect the right sockets on both replicas; with Redis stopped, the sweep (2 s on the test stack) disconnects a removed member | stack |
| P4-D7c 7c-7, P4-D7d 7d-6, 7d-7 | R6b only on `restored: true`; R7 and R8 banners keep the text; R9 Viewer mode, `access/me` only on load and after a server-initiated disconnect; fallback keeps the mode on 503 (fake DOM, new file) | api |
| P4-D7c 7c-9 | both metrics appear on `/metrics/prometheus`; `/metrics` JSON unchanged (the frozen test already pins it) | api |
| P4-D7c 7c-8 | `share.html`, `history.html` basic flows (fake DOM, new file) | api |

### 7.3 Measurements to report at the end (not pass/fail gates beyond the existing ones)
- Time per test group at the first full run of Phase 4 and at the end, against the baseline (section 5: 1185 s). Past 20 minutes: P3-A comes back with the table.
- Write p95 from the existing load test before and after (baseline 6.1 ms first 10 s, 7.2 ms last 10 s; limit 200 ms). If it roughly doubles: P4-D5's Revisit when (5b-2).
- Domain suite duration (NFR3).

## 8. Sub-phase split (APPROVED 2026-11-19, with the architect's change to the full runs)

Order follows the dependencies (domain -> storage -> HTTP -> real-time and client -> verification). Each sub-phase: short plan -> implement -> tests and mutation checks -> diff, Phase 3 test mapping and `git status` / `git diff --cached --stat` shown to the architect -> commit only when told. **Every sub-phase from 4b on ends with the full `DEPLOY_SOURCE=worktree npm test`** (architect's change, 2026-11-19: implement + test, fresh reviewer, full run, report), because 4b and 4c touch exactly what the frozen API tests exercise, so the "no frozen file changes" prediction is checked as early as possible. 4a uses `npm run test:unit` during the work plus one full run at its end. After each commit, the clean-checkout test and the clone-mode deploy test run again (they read the committed state).

| Sub-phase | Scope | Decisions | ACs proven | Phase 3 tests changed (allow-list) |
|---|---|---|---|---|
| **4a Domain and guards** | `src/domain/` (6 files); domain unit tests; `domain-boundary.test.js`; `phase3-tests-unchanged.test.js` with the allow-list; count floors in `tests/run.js` + `tests/test-counts.json`. No wiring: nothing outside `src/domain/` and the guards changes. Fully in memory, about 1 s. | D1, D2, D3, D4 (rules), D5 (shape), D6, D7a, D7d 7d-3, 7d-5 | AC1, AC2 (domain), AC6 | `tests/run.js` (floors) |
| **4b Storage** | migration 005; `src/ports/storage.js`; `postgres.js` (load, CTE save, `changeAccess` with `FOR UPDATE`, list, revisions, `findByEmail`, pool 20, `db_pool_waiting`); in-memory fake; contract tests; `wipe-data.sh`; README runbook and pool formula | D7b, D5 5c | AC2 (database) | `documents.contract.js`, `memory-storage.js` |
| **4c HTTP** | handlers call the domain; `route()` and the error mapper for `DomainError`; new routes; 403 / domain-rule 400 / 500 invariant; `doc_save_conflicts_total`; nginx share rate limit. **Done when also includes:** the `src/http/` half of check (4) in `tests/unit/domain-boundary.test.js` (no `ownerId` / `owner_id` / level names) is added and passes (approved 2026-11-19, 4a point B). **Restore order (4a reviewer finding 7, approved 2026-11-19):** the restore handler calls `assertCan(user, 'restore')` on the loaded Document **before** fetching revision n, so a Viewer gets 403 (and a non-member 404) whether or not revision n exists; only a member with the right can learn that a revision number is missing | D3, D4, D7c 7c-1 to 7c-5, 7c-9 | AC3, AC5 | `handlers-docs.test.js` |
| **4d Real-time and client** | join and edit via the domain; `disconnectFromDoc` (port, Socket.IO, fan-out, in-memory); sweep access re-check; restore `saved` with `restored: true`; `doc.html` R6b, R7-R9; `share.html`, `history.html`. **Done when also includes:** the `src/realtime/` half of check (4) in `tests/unit/domain-boundary.test.js` is added and passes (approved 2026-11-19, 4a point B) | D5 socket path, D7c 7c-6 to 7c-8, D7d 7d-6, 7d-7 | AC4 | `realtime-handlers.test.js`, `memory-realtime.js` |
| **4e Verification and documentation** | full run and timing per group (P3-A if over 20 min); write p95 before/after; mutation-check list; raise the count floors; as-built diagram (checked against the code) for approval; `phase4-summary.md`; `phase4-handoff.md` | all | AC7 | - |

### 8.0 Test runs from 4a on (architect's rule, 2026-11-19)
- **At the end of 4b, 4c, 4d and 4e** (each changes running code): the full `DEPLOY_SOURCE=worktree npm test`, with the time per group.
- **While working inside a sub-phase:** only `npm run test:unit`, the api group, and the specific stack tests the change touches (run one file with `node --test --test-concurrency=1 tests/stack/<file>.test.js`).
- **While a full run is going:** prepare the next step (for example the next sub-phase's short plan) in parallel, and bring the run result and that step to the architect together.

### 8.1 Sub-phase 4a: details settled by the architect (2026-11-19)
Details inside the existing decisions (not new decisions):
- **A. Skip check scope (P4-D7d 7d-3):** the skip/todo/only check runs on every file under `tests/`, with one named exception: `tests/workos/staging.test.js` (the opt-in staging group; it skips itself when the WorkOS keys are missing; not part of `npm test`). The reason is written next to the exception, so a test folder added later is still checked.
- **B. Check (4) of `domain-boundary.test.js` (P4-D7a 7a-4):** cannot pass while the handlers still hold the owner rule, so the `src/http/` half arrives in 4c and the `src/realtime/` half in 4d (added to their rows above).
- **C.** `unshare` of a user without a grant is a no-op with no event (like a same-level re-grant).
- **D.** `unshare` that targets the owner is a domain-rule 400, code `cannot_remove_owner`.
- **E.** Granting `owner` or any unknown level is one code, `invalid_level` ("Level must be editor or viewer").
- **F.** `no_account` is decided inside `Document.share()`: the handler passes a `null` target when the email lookup finds nobody, so the 404 -> 403 -> 400 order stays in the domain.

### 8.2 Sub-phase 4b: details settled by the architect (2026-11-19)
Details inside the existing decisions (not new decisions):
1. **Old and new port methods side by side.** The handlers still call `findOne`, `updateWhere`, `deleteWhere` and `list(where)`, so 4b adds the P4-D7b methods next to them; **4c removes the old methods** with their contract cases and the old-claim -> new-test mapping.
2. **New contract cases live in `tests/contract/documents.contract.js`** (on the allow-list), replacing the separate `title-rule.contract.js` of section 7.1. Reason: a new contract file would need the guarded Phase 3 runners `tests/contract/postgres.run.js` and `tests/unit/contracts.test.js` to change; in the existing file the cases run on both implementations with no guarded file changed.
3. **Only the list-equals-`canRead` contract case imports the domain** (`Document.load(state).canRead`). Reason: comparing the list query with a hand-written "owner or has a grant" would only compare it with a third copy of the rule; the drift 7b-2 guards against is between the query and the domain. The adapter and the fake never import the domain.
4. **Temporary behaviour between the 4b and 4c commits:** `POST /api/docs` with a title over 200 code points answers 503 (the database CHECK), until 4c answers it with the domain's 400 "Title is too long". No frozen test sends such a title.
5. **`poolWaiting()` on the Storage port** (read-only; both implementations; the contract file), exposed as the gauge `db_pool_waiting` on `/metrics/prometheus` only.
6. **One clock for stored times:** every stored time of a document, grant and revision (`created_at`, `updated_at`, `granted_at`, revision `created_at`, `last_revision_at`) comes from the app-supplied `now`, never the database's `now()`, so `createdAt <= updatedAt` always holds (contract case). Until 4c, the Phase 3 `create` without `now` and `updateWhere` use the app process's clock.

### 8.3 Sub-phase 4c: details settled by the architect (2026-11-19)
Details inside the existing decisions (not new decisions). 4e writes the response details into the as-built contract list.
1. **Old port methods:** 4c removes `list(where)`, `updateWhere` and `deleteWhere` (with their contract cases and the mapping); **`findOne` stays until 4d**, because the real-time join (`src/realtime/handlers.js`) still uses it; 4d removes it with its contract cases.
2. **`tests/unit/contracts.test.js` joins the allow-list** for one change: its fault-switch test calls `documents.list({ ownerId })`, which 4c removes; it becomes `listForUser`. The claim ("`failNext` fails only the next calls") is unchanged.
3. **The save-conflict counter** goes through `res.locals.saveConflict = { shared }` -> the access log -> `recordHttp({ ..., saveConflict })` -> `doc_save_conflicts_total{shared}` in `prometheus.js`. No new metrics method, so the guarded `tests/fakes/test-app.js` (a fake metrics object with a fixed set of methods) does not change.
4. **`app_errors_total{kind="invariant"}` appears on its first occurrence only** (not zero-initialised), because the guarded `tests/unit/metrics.test.js` pins the fresh output of `app_errors_total`.
5. **Response details (contract additions):**
   - `GET /api/docs/:id/revisions/:n` for a missing revision: 404 `{ "error": "Revision not found" }` (after 404 / 403 on the document).
   - Input-format 400s (before 404): `{ "error": "Invalid revision number" }` (`:n` not a whole number from 1); `{ "error": "Email is required" }` (`PUT .../access` without a non-empty string `email`); `{ "error": "Invalid user id" }` (a malformed `:userId` in `DELETE .../access/:userId`; approved in the 4c review); the restore body's `version` uses the PUT texts ("Version is required", "Version must be a positive integer").
   - `PUT /api/docs/:id/access` answers **200** with `{ userId, email, level, grantedAt }` (also for a same-level re-grant, which changes nothing).
   - `DELETE /api/docs/:id/access/:userId` and `DELETE /api/docs/:id/access/me` answer **204**, also when there was nothing to remove.
   - Domain-rule 400 messages (from `src/domain/`): "The owner already has full access", "A document can have at most 50 collaborators", "The owner cannot leave the document; delete it instead", "The owner cannot be removed", "Level must be editor or viewer", "No account with that email", "Title is too long".
   - **`saved` with `restored: true` is sent by the 4c restore route** (the AC5 test needs it); only the client's R6b reaction stays in 4d.
6. **p95 in 4c:** the load group of the 4c full run is run 1; the load group runs twice more (three values), method of section 5.1.
7. **Approved in the 4c review:** (A) the domain API `Document.create({ id, title, creatorId, now })` and the read-only `Document#toRecord()`, so `src/http/` never names the owner field (check (4)); (B) the Phase 3 storage claim "a version past the integer limit is a storage error, and nothing changes" is **retired**: no port method can raise the stored version past the limit; its meaning is proven by the domain's `limit_reached` test and the PUT-at-2147483647 handler test; (C) the 400 "Invalid user id". The AC5 api test's 61 s wait is accepted (the 1-minute floor is a fixed constant, P4-D4).
8. **The share limit also covers the `/_replica` paths** (`PUT /_replica/app1|app2/api/docs/*/access`), so the per-replica paths are not a way around P4-D7c 7c-5, the same reason as the auth limit (P2-D2b). It was in the 4c plan (section 3, "Metrics and nginx", in the 4b report) that the architect approved on 2026-11-19; recorded here for traceability on 2026-11-20.

### 8.4 Sub-phase 4d: details settled by the architect (2026-11-19)
Details inside the existing decisions (not new decisions):
1. **The stored edit right:** `onJoin` returns `{ ok: true, canEdit }`; the gateway stores `canEdit` for the connection and document and acks exactly `{ ok: true }` (frozen tests pin the ack); `Connection` gains `canEdit(docId)`. The relay checks only the stored right (no storage).
2. **One user's sockets on one document:** each socket that joins also joins the room `doc:<id>:user:<userId>`; `disconnectFromDoc(docId, userId)` disconnects that room (without `userId`: the room `doc:<id>`), through the Redis fan-out.
3. **The sweep's access re-check:** `documents.levelsFor([{ docId, userId }])`, ONE query (`unnest ... WITH ORDINALITY`, results in the input order), in the storage port, both implementations and the contract.
4. **`localConnections()`** returns `{ id, tokenHash, userId, docs: [{ docId, canEdit }] }` in both implementations.
5. **A disconnect closes the whole socket**, including any other document it joined (accepted; one editor page uses one socket for one document).
6. **AC4 is deterministic:** live co-editing is shown by R1 deltas in both directions through nginx across both replicas; the collision is two PUTs on the same base version (one 200, one 409), not two saves timed inside one save window.
- **Facts from the implementation:** `findOne` is removed (the last owner-conditioned method); a join on a stored row that breaks an invariant answers `not_found` and is logged as `kind="invariant"` (the page works without real-time; its GET answers the 500); R9's `access/me` runs after the Phase 2 load steps (draft offer, draft keep-alive) and before joining, because the frozen draft test pins that load order; the disconnect calls are made after the storage write succeeds (level change of an existing member only, removal that removed a grant, leave, delete).
- **Fixed after the 4d review (approved by the architect, 2026-11-19, in the 4d review):** (1) one canonical, lower-case document id for rooms, stored rights and the relay, and the sweep matches `levelsFor` rows by position (an upper-case URL id had made disconnects miss and the Postgres sweep disconnect legitimate editors); (2) a socket joins its per-user room before the access check and is not added if it closed meanwhile, so an access change landing during a join still reaches it (left: a delete landing exactly in that window is caught by the next sweep); (3) `history.html` restores with the version read when the page was opened (P4-D4 4b), not one read just before the restore.

Orchestration (AI Agentic Coding patterns): each sub-phase is a Plan-then-Execute loop; after implementation, an independent reviewer (a fresh agent given only the code and the decision records, not my conclusions) checks the diff against the records before the diff goes to the architect; 4e uses a Sequential Pipeline (as-built diagram approved first, then the summary). Not parallelised: 4b-4d touch overlapping handler and test files, and each needs the architect's approval in turn.

Risks to watch: the one-statement CTE save is unproven on this schema (4b proves it first); "no frozen file must change" is a prediction until the first full run (end of 4a, then every sub-phase); 10x figures (pool, reads) cannot be measured on this machine.
