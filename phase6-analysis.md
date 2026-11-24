# CollabDocs Phase 6 analysis: patterns, CQRS, Event Sourcing, microservices, modular monolith

The five analyses of the Phase 6 worksheet, grounded in this codebase. Each numbered heading answers one item of the approved coverage checklist. The decisions behind the verdicts are P6-D6 and P6-D7 in `architecture-decisions.md`; the past decisions they rest on are the ADRs in `adrs/`; the load stages are in `scaling-roadmap.md` (Stage 1 MVP 1,000, Stage 2 10K, Stage 3 100K, Stage 4 1M concurrent users).

Figures marked "assumption" are not measured and not derived from the log. The three-perspective vote that fed the verdicts is at the end, then the findings and the appendix.

---

## Analysis 1. Pattern recognition

### 1.1 Every pattern used, and where in the code

| # | Pattern | Where in the code |
|---|---|---|
| P1 | Layered architecture (web, application, domain, infrastructure) | the folders `src/web/`, `src/application/`, `src/domain/`, `src/infrastructure/`; the direction is enforced by `tests/unit/layers.test.js` |
| P2 | Ports and adapters | ports (documentation only) in `src/infrastructure/ports/storage.js`, `realtime.js`, `identity.js`; adapters in `src/infrastructure/adapters/` (`postgres.js`, `socketio.js`, `redis-fanout.js`, `workos.js`, `prometheus.js`); one import site per library |
| P3 | Composition root with constructor injection | `server.js` builds every adapter and passes them in: `createApp(deps)` in `src/web/app.js`, `createApplication(deps)` in `src/application/index.js`, `createAuthService` in `src/infrastructure/auth-service.js` |
| P4 | Repository | the `documents`, `revisions`, `users`, `sessions` repositories of `createPostgresStorage` in `src/infrastructure/adapters/postgres.js` and of `tests/fakes/memory-storage.js`; plain data in and out |
| P5 | Aggregate | `Document` in `src/domain/document.js` (members, rights, version, revision trigger); `Revision` in `src/domain/revision.js` (append-only) |
| P6 | Value object | `Title` in `src/domain/title.js`; `AccessLevel` in `src/domain/access-level.js` (a frozen table of levels and rights rather than instances: a value object in P4-D2's terms, an enum plus a policy table in others) |
| P7 | Domain events | the factories in `src/domain/events.js` (ids only, frozen); collected in `Document` and taken with `pullEvents()` |
| P8 | Event dispatcher (Observer through a type map) | `createDispatcher` in `src/application/dispatcher.js`: one map from event type to effect, run after the commit |
| P9 | Use case (application service) | U1-U15 in `src/application/documents.js`, `sharing.js`, `revisions.js`, `realtime.js`, assembled by `createApplication` |
| P10 | DTO and mapper | `toDocument`, `toListItem`, `toMyAccess`, `toAccessEntry` and the revision mappers in `src/application/mappers.js` |
| P11 | Exception translation (one error table) | `DomainError` (`src/domain/errors.js`), `ApplicationError` (`src/application/errors.js`), storage errors (`src/infrastructure/errors.js`), mapped to statuses once in `src/web/http/middleware/error-mapper.js` |
| P12 | Optimistic concurrency control | the `version` column and the conditional UPDATE of `saveContent` in `src/infrastructure/adapters/postgres.js`; `Document.save` checks the base version; the loser gets 409 |
| P13 | Publish/subscribe fan-out | `src/infrastructure/adapters/redis-fanout.js` (`@socket.io/redis-adapter`) carries room messages between the replicas |
| P14 | Gateway | the RealtimeGateway port (`src/infrastructure/ports/realtime.js`), implemented by `createSocketIoGateway` in `src/infrastructure/adapters/socketio.js`; the rules stay in `src/web/realtime/handlers.js` |
| P15 | Middleware pipeline (chain of responsibility) | `src/web/http/middleware/` (`request-context.js`, `access-log.js`, `session.js`, `require-json.js`, `error-mapper.js`), wired in `src/web/app.js` |
| P16 | Server-side opaque session | the `sessions` table (`db/migrations/002_auth.sql`), cookie `sid`, `src/web/http/middleware/session.js`; WorkOS tokens never authorize a request |
| P17 | Anti-corruption layer for the identity provider | `src/infrastructure/adapters/workos.js` returns result values in our own terms (the identity port); `AuthService` maps users by provider id and creates our session |
| P18 | Snapshot history | the `revisions` table (`db/migrations/005_domain.sql`): the full replaced text on a time or change-of-saver trigger |
| P19 | Factory functions over closures | every use case is `({ deps }) => async (input) => ...`; `createDispatcher`, `createSocketIoGateway`, `createPostgresStorage` |
| P20 | Test doubles with shared contract tests | `tests/fakes/memory-storage.js`, `memory-realtime.js`, `memory-identity.js`; shared contract files in `tests/contract/` for the documents, users, sessions and identity ports (for example `tests/contract/documents.contract.js`) run against both implementations (the RealtimeGateway has none); the HTTP fake WorkOS in `tests/helpers/fake-workos.js` |
| P21 | Characterization tests | `tests/unit/golden-shapes.test.js` and `tests/unit/key-pins.test.js`, pinned by sha256 before the Phase 5 move |
| P22 | Reconciliation loop | the 60 s timer in `server.js` runs the session sweep and U15 `checkLiveAccess` (`src/web/realtime/handlers.js`, `src/application/realtime.js`): it closes any socket whose session or access is gone, whatever event was missed |
| P23 | Graceful degradation (soft dependency) | `src/infrastructure/adapters/redis-fanout.js`: without Redis each replica still serves its own sockets; saves and reads do not depend on Redis |
| P24 | Reverse proxy and load balancer | nginx in front of the two replicas (`nginx/nginx.conf`) |
| P25 | Edge rate limiting | `limit_req` zones in `nginx/nginx.conf` on login and callback and on the share route, answered with 429 by nginx |
| P26 | Retry with jittered backoff (client) | `public/doc.html`: the save retry on 503 and the socket rejoin |

### 1.2 Which phase introduced each pattern

| Pattern | Phase and decision |
|---|---|
| P1 Layers | Phase 3 (P3-D6), regrouped by layer between Phases 4 and 5 (SRC-D1), domain rule Phase 4 (P4-D7a), application rule Phase 5 (P5-D5); ADR 0008 |
| P2 Ports and adapters | Phase 3 (P3-D1, P3-D2); ADR 0008 |
| P3 Composition root | Phase 3 (P3-D5), `createApplication` Phase 5 (P5-D5 amendment A1); ADR 0008 |
| P4 Repository | Phase 3 (P3-D2, P3-B), plain-data port Phase 4 (P4-D7b); ADR 0003, ADR 0009 |
| P5 Aggregate, P6 Value object | Phase 4 (P4-D2, P4-D5); ADR 0009, ADR 0010 |
| P7 Domain events | Phase 4 (P4-D6); ADR 0011 |
| P8 Dispatcher | Phase 5 (P5-D4); ADR 0011 |
| P9 Use case, P10 DTO and mapper | Phase 5 (P5-D1, P5-D2); ADR 0012 |
| P11 Exception translation | Phase 3 (P3-D3), one application error table Phase 5 (P5-D3); ADR 0012 |
| P12 Optimistic concurrency | Phase 1 (D2b, Item 1, Item 5); kept as the persistence guard in Phase 2 (P2-D3b); ADR 0006, ADR 0003 |
| P13 Pub/sub fan-out | Phase 2 (P2-D3); ADR 0005 |
| P14 Gateway | Phase 3 (P3-D2, the real-time interface); ADR 0005, ADR 0008 |
| P15 Middleware pipeline | Phase 3 (P3-D3, P3-C); ADR 0007, ADR 0008 |
| P16 Opaque session | Phase 2 (P2-D2b), kept in 2e (P2-E1); ADR 0004 |
| P17 Anti-corruption layer | Phase 2e (P2-E1, P2-S10 no SDK), the port in Phase 3 (P3-D2); ADR 0004 |
| P18 Snapshot history | Phase 4 (P4-D4); ADR 0010 |
| P19 Factory functions | Phase 3 (`createApp(deps)`, P3-D5); per use case in Phase 5 (P5-D1) |
| P20 Test doubles and contract tests | Phase 2e (the fake WorkOS, P2-E3), Phase 3 (P3-D4); ADR 0013 |
| P21 Characterization tests | Phase 5 (P5-D2, pinned by the P5-D6 amendment); ADR 0013 |
| P22 Reconciliation loop | Phase 2 (P2-D3c, the session sweep), access sweep Phase 4 (P4-D7c 7c-6), as U15 Phase 5 (P5-D1); ADR 0005 |
| P23 Graceful degradation | Phase 2 (P2-D3, P2-D5 SLA with Redis degraded); ADR 0005 |
| P24 Reverse proxy and load balancer | Phase 1 (D1, Item 2); ADR 0002 |
| P25 Edge rate limiting | Phase 2 (P2-S5 A1, login), Phase 4 (P4-D7c 7c-5, share); ADR 0004 |
| P26 Retry with jittered backoff | Phase 2 (P2-S3 save retry; P2-D3 client reconnect); ADR 0006 |

### 1.3 What problem each pattern solves

- **P1 Layers:** HTTP and socket details, business rules and I/O were in one file in Phase 0 (P0-9); layers let each change alone and let the rules be tested without Docker (ADR 0008).
- **P2 Ports and adapters:** a library (pg, socket.io, WorkOS) can be swapped or faked in one place; the in-memory implementations make `npm run test:unit` run in about a second (ADR 0008, ADR 0013).
- **P3 Composition root:** one place decides which implementation runs; tests build the same graph with fakes (`tests/fakes/test-app.js`) instead of patching modules.
- **P4 Repository:** the domain never sees SQL; the storage port knows no business rule (ADR 0009, plain data).
- **P5 Aggregate:** one consistency boundary for a document's members, rights and version, so who may do what is decided in one place. Grant changes run under one row lock (`changeAccess`); a save checks the right on the loaded aggregate and then writes with a conditional UPDATE on the version only, so a revoke is not strict: a save already checked can land about one round trip after it (ADR 0009).
- **P6 Value object:** the title and access-level rules exist once (trimming, length, which level may do what).
- **P7 Domain events:** the aggregate states what happened without knowing who reacts (ADR 0011).
- **P8 Dispatcher:** real-time effects (`saved`, disconnects) run only after the write committed, so a failed write has no effect (no phantom events), and a failed effect never turns a committed write into an error (P5-D4, ADR 0011).
- **P9 Use case:** the route handler parses and makes one call; the order of checks that produces the status order lives in one function per operation (ADR 0012).
- **P10 DTO and mapper:** a new or renamed domain field never reaches the API by accident (P5-D2); the document shape stays fixed.
- **P11 Exception translation:** one table turns typed errors into statuses and bodies; handlers do not write error statuses (`tests/unit/layers.test.js` AC2 check).
- **P12 Optimistic concurrency:** two writers on one document; the second gets 409 instead of silently overwriting (ADR 0006).
- **P13 Pub/sub fan-out:** two stateless replicas; a delta sent on one reaches sockets on the other (ADR 0005).
- **P14 Gateway:** the socket library only moves messages; who may join and which sockets close is decided in library-free code.
- **P15 Middleware pipeline:** the request ID, the access log line, the session check and the JSON check are applied once, in order, to every request (ADR 0007).
- **P16 Opaque session:** logout revokes at once and closes the session's sockets; a stolen provider token authorizes nothing (ADR 0004).
- **P17 Anti-corruption layer:** WorkOS response shapes stay inside one adapter; the rest of the code speaks in our users and sessions.
- **P18 Snapshot history:** FR3 history and restore without storing every save (about 346 GB/day at MVP if every save were kept, ADR 0010).
- **P19 Factory functions:** each use case gets only the dependencies it needs, with no classes or container.
- **P20 Test doubles and contract tests:** for storage and identity, the fake and the real implementation cannot drift, because the same contract file runs against both (ADR 0013); the in-memory real-time gateway has no shared contract.
- **P21 Characterization tests:** the Phase 5 move of code into `src/application/` was proven to change no byte of output (ADR 0013).
- **P22 Reconciliation loop:** best-effort effects can be lost (a failed disconnect, a missed event); the sweep makes the live state converge to the stored one within 60 s.
- **P23 Graceful degradation:** a Redis outage costs cross-replica live editing, not saving, so the SLA math can count Redis as soft (P2-D5).
- **P24 Reverse proxy:** one entry point, health-based routing to stateless replicas (ADR 0002).
- **P25 Edge rate limiting:** login abuse and email probing on the share route are limited once for all replicas.
- **P26 Retry with jittered backoff:** a short storage or socket outage does not turn into a thundering herd of retries, and is never shown as a logout (P2-S3).

### 1.4 Applied explicitly or recognized afterwards

The rule: a pattern is **explicit** when its name, or the thing it names, appears in the decision text when it was decided; **recognized afterwards** when the code has the shape but the log never used that name.

- **Explicit (named in the decision):** P12 optimistic concurrency (D2b: "Optimistic concurrency, detection only"), P23 graceful degradation (P2-D3, "soft dependency"), P24 reverse proxy (D1), P25 rate limiting, P26 jittered backoff (P2-S3), P1 layers, P2 ports and adapters, P3 composition root (P3-D5, "composition root"), P4 repository, P5 aggregate, P6 value object (P4-D2), P7 domain events, P8 dispatcher (P5-D4, "dispatcher"), P9 use case, P10 DTO and mapper, P11 one error table, P13 pub/sub (P2-D3), P14 gateway (P3-D2), P15 middleware pipeline (P3-D3), P16 opaque session, P18 snapshots (ADR 0010), P20 contract tests and test doubles (P3-D4), P21 characterization tests (P5-D2).
- **Recognized afterwards:**
  - P8 as **Observer**: the log names a dispatcher and a type map, never Observer.
  - P15 as **chain of responsibility**: the log says "middleware pipeline".
  - P17 as **anti-corruption layer**: P2-E1 and P3-D2 describe a three-method interface with result values; the DDD name was never used.
  - P22 as a **reconciliation loop**: the log calls them sweeps.
  - P19 **factory functions**: only `createApp(deps)` is called a factory (P3-D5); the per-use-case factory shape came from P5-D1's "each use case is its own function with only the dependencies it needs".

### 1.5 Code-level diagram: layers, boundaries, dependencies

Generated from the import matrix in `tests/unit/layers.test.js` (P6-D4): each arrow is an import between project files (and the libraries) that exists in the code today and that the test allows; Node built-ins other than `node:crypto` are left out. The test forbids the arrows listed under the diagram; it does not restrict what `server.js` imports, Node built-ins in the web and infrastructure layers, or imports inside one layer. It shows imports, not runtime calls: the web layer calls the use cases, and the use cases call the repositories and the gateway, through objects `server.js` injects (`createApp(deps)`, `createApplication(deps)`), with no import. The deployment view (containers, hosts, protocols) is the cumulative diagram at the top of `architecture-decisions.md`.

```mermaid
flowchart TB
  root["server.js<br/>composition root"]

  subgraph WEB["src/web/ (web layer)"]
    app["app.js<br/>(Express, only here)"]
    http["http/routes, http/middleware"]
    rt["realtime/handlers.js"]
  end

  subgraph APP["src/application/ (application layer)"]
    uc["index.js createApplication<br/>documents, sharing, revisions, realtime<br/>(U1-U15)"]
    disp["dispatcher.js"]
    map["mappers.js, errors.js"]
  end

  subgraph DOM["src/domain/ (domain layer)"]
    doc["document.js, revision.js"]
    vo["title.js, access-level.js, events.js"]
    derr["errors.js"]
  end

  subgraph INF["src/infrastructure/ (infrastructure layer)"]
    ad["adapters/<br/>postgres, socketio, redis-fanout,<br/>workos, prometheus"]
    auth["auth-service.js"]
    ierr["errors.js, log.js"]
    ports["ports/ (documentation only;<br/>contract in tests/contract/)"]
  end

  libs["libraries: pg, socket.io, redis,<br/>@socket.io/redis-adapter, prom-client, fetch"]
  crypto["node:crypto"]

  root --> app
  root --> rt
  root --> uc
  root --> ad
  root --> auth
  root --> ierr
  app --> http
  http --> map
  http --> derr
  http --> ierr
  rt --> http
  rt --> derr
  rt --> ierr
  uc --> disp
  uc --> map
  uc --> doc
  uc --> vo
  uc --> crypto
  disp --> crypto
  doc --> vo
  doc --> derr
  vo --> derr
  ad --> ierr
  ad --> libs
  auth --> ierr
  auth --> crypto
  http --> crypto
```

Boundaries the test enforces (the arrows that are missing on purpose):
- `src/domain/` imports nothing outside `src/domain/`, and uses no clock, randomness, environment, I/O or timer.
- `src/application/` imports only `src/application/`, `src/domain/` and `node:crypto`; no library, no web, no infrastructure.
- `src/web/` imports no adapter and no port; from the domain only `errors.js`; from the infrastructure only `errors.js` and `log.js`.
- `src/infrastructure/` imports nothing from web, domain or application.
- Only `server.js` imports `src/infrastructure/adapters/`; each library has exactly one import site.

---

## Analysis 2. CQRS

### 2.1 What changes with separate command and query models

Today one model serves both. The use cases split cleanly:
- **Commands** (change state, load the `Document` aggregate, emit events): U2 create, U4 save, U5 delete, U8 share, U9 leave, U10 remove a collaborator, U13 restore.
- **Queries** (read only): U1 list, U3 get, U6 `access/me`, U7 list access, U11 list revisions, U12 get a revision; U14 join is a query used by the socket path; U15 is a query whose result triggers disconnects.

Today U3, U6, U7, U11, U12 and U14 load the whole aggregate (content and up to 50 grants) and ask `assertCan`, then map it with `src/application/mappers.js` (U14 reads the session first). Two queries already do not: U1 uses `listForUser` in `src/infrastructure/adapters/postgres.js`, a flat summary query, and U15 uses `levelsFor`, one flat lookup of many (document, user) levels. Those two are already small read models inside the write database.

With separate models: the commands keep the `Document` aggregate and the conditional write unchanged; the queries read a flat, denormalized view (for the list: one row per user and document with title, `updatedAt` and level) through their own repository, and skip `Document.load`. The mappers stay the API boundary, so the response shapes do not change. What changes is that the query side no longer runs the domain's read rule; it reads a result computed when the command ran.

### 2.2 Where the read model would live

- **A projection table in the same Postgres (chosen first, P6-D6):** for example `document_list(user_id, document_id, title, updated_at, level)`, keyed by user. Same backups, same transaction available, no new infrastructure.
- **Redis:** fast, already deployed, but today a soft dependency (ADR 0005): a read model in it would make Redis a hard dependency of the list and change the SLA math (P2-D5).
- **A search index** (for example OpenSearch): needed only when full-text search across documents is a requirement; it is the first durable consumer that ADR 0011 names as its trigger.

At roadmap Stage 3 the documents are sharded by document id, so a list keyed by user cannot be a query on the shards; the projection then moves to its own store keyed by user (`scaling-roadmap.md`, Stage 3).

### 2.3 How it stays in sync with the write model

- **First step, no events needed:** the projection rows are written in the same transaction as the command: in `changeAccess` (grants), `saveContent` (`updated_at`), and the create and delete statements. The list is then consistent with the write, but the cost is larger than one row: a projection keyed by user holds one row per member, so a save that changes `updated_at` rewrites up to 51 rows (the owner plus 50 collaborators, `MAX_COLLABORATORS` in `src/domain/document.js`), and `saveContent` stops being the single statement of P4-D7b 7b-4 unless the projection update joins that statement. Keeping `updated_at` on one per-document row and only membership in the per-user rows avoids the fan-out, at the price of a join on read.
- **Asynchronous read model, later:** the events are not enough today. They are ids only, dispatched in process, fire-and-forget, after the commit, with no outbox, no event id and no storage (ADR 0011). A crash between the commit and the dispatch loses the event, which is fine for best-effort socket effects but not for a read model. So an asynchronous projection needs the outbox written in the save transaction, event ids for idempotent consumers, and a broker or a polling relay: the prerequisites P6-D6 lists before any extraction.
- **Repair:** like the access sweep for sockets (U15), a rebuild job that recomputes the projection from the write model is the backstop.

### 2.4 At what scale it is worth its complexity

- **Stage 1 (MVP) and Stage 2 (10K): not worth it.** The list query is one indexed query per page view; read p95 is asserted under 200 ms at 100 writes/s, and no measurement shows the list as a cost. Stage 2's break points are history plus backups and Postgres write load (`scaling-roadmap.md`), which a read model does not touch.
- **Stage 3 (100K): worth it for the list.** Sharding by document id makes the "owner or has a grant" query a scatter across shards; a projection keyed by user turns it back into one lookup. That is the roadmap's Stage 3 change.

### 2.5 What problem it solves that the current architecture does not

- **The second copy of the read rule.** The list query in `listForUser` ("owner or has a grant") repeats `Document.can(user, 'read')` in SQL; only the contract test keeps them in step (ADR 0009, Consequences). A projection written by the command, from the domain's decision, removes the copy from the read path.
- **Lists across shards** (Stage 3), as in 2.4.
- **What it does not solve:** the cost of a save. Every save is a load plus a conditional write (ADR 0009: twice the queries of Phase 3, 800/s at MVP peak); that is the command side, and CQRS adds a projection write to it rather than removing anything.

### 2.6 Is eventual consistency acceptable for a real-time editor?

The editor already accepts it for the live view: deltas reach other sessions through a best-effort Redis fan-out, may be missed, and are repaired by R1/R3 (resync on a base mismatch) and R2 (ADR 0005, ADR 0006). The question is the persisted state and the reads that decide. Eventual consistency is acceptable there only for the list and the revision list, not for anything the conflict model or the access rule depends on:
- **The body and version:** the client keeps `version` and saves with it; a stale version from a lagging read model makes the next PUT a false 409, and a stale body adopted under R2 would replace the text with an older one (ADR 0006, R1-R6).
- **Access:** a lagging `access/me` or join check would let a removed member keep reading or editing; that is a security bug, not staleness (P6-D6 Tradeoff). Today access reads come from the write model, and even so a revoke is not strict by about one round trip (ADR 0009); a projection would widen that window to the projection's lag.
- **The list:** a newly shared document appearing a second late is acceptable; the same-transaction projection avoids even that.

### 2.7 When it stops being acceptable

- When the read decides a write: the version for the next PUT, the hash a client compares under R6, the base of a delta (ADR 0006).
- When the read decides access: U3 get, U6 `access/me`, U14 join, U7 list access right after a revoke (ADR 0009, and logout closing sockets at once, ADR 0004).
- Read-your-own-writes in the UI: the creator of a document expects it in their list at once, so even the list must not lag the creator's own command; the same-transaction projection gives this, an asynchronous one would need the client to merge its own creates.

### 2.8 Verdict

**Not now; later, for the list and search side only** (P6-D6). The body, version, join, access and `/api/auth/me` stay on the write model. The first step when triggered is a projection updated in the same transaction, before any asynchronous read model.

### 2.9 The trigger that would change the verdict

- **Trigger:** the p95 of `http_request_duration_seconds{method="GET",route="/api/docs"}` near 200 ms: the list's latency (the method label separates it from `POST /api/docs`, which shares the route label), already collected per replica by `src/infrastructure/adapters/prometheus.js` (P6-D6 amendment). The load test cannot show it: it reads only `GET /api/docs/:id`, never the list (`tests/load/load.test.js`). Limits of the series: the histogram has no status label, so the fast 401 and 503 answers of the session middleware mounted on `/api/docs` (`src/web/app.js`) are in it and pull the p95 down; its buckets around the threshold are 100, 200 and 500 ms, so "near 200 ms" is coarse; and no alert rule watches it (`monitoring/rules.yml`), so it is read on the dashboard.
- **Trigger:** once a Postgres exporter is deployed (none today; `monitoring/prometheus.yml` scrapes only the app), Postgres CPU dominated by list reads (and search reads, if a search feature is ever added; none exists today). The third trigger is a requirement, not a metric: the first durable consumer that needs a read model, such as a search index (ADR 0011), which exists only once full-text search across documents becomes a requirement (2.2); the roadmap places it at no stage.
- **Trigger:** roadmap Stage 3 (100K): documents sharded by document id, so the list can no longer be one query.

---

## Analysis 3. Event Sourcing

### 3.1 Snapshots vs Event Sourcing: storage size

- **Snapshots today (ADR 0010, P4-D4 4a):** at most about 0.2 TB/year at MVP with the time rule, 0.4 TB/year with the change-of-saver rule (upper bound, 24 hours of typing), 2-4 TB/year at 10K.
- **Every save as an event, full text:** 200 saves/s on average at MVP x 20 KB x 86,400 s = about 346 GB/day, about 126 TB/year (assumption: full-text events, MVP load from the Phase 1 sizing; ADR 0010 gives the same 346 GB/day).
- **Every live delta as an event:** 4,000 deltas/s at MVP peak (P2-D3) x 100-200 B is 0.4-0.8 MB/s; held all day, about 35-69 GB/day, about 52 GB/day at 150 B (assumption: peak rate around the clock). Small, but these deltas cannot be the stream (3.7).
- **Every save as a diff event:** small, but no diff is computed or sent today: the PUT carries the whole text (ADR 0006).

### 3.2 Query performance

- **Today:** the current state is one row (`documents.load`); a past state is one row (`revisions.get` behind U12 `getRevision`); the revision list is one indexed query (U11).
- **With Event Sourcing:** the current state is a fold over the document's events since the last snapshot, so every U3 get, U4 save (which loads first) and U14 join replays. A document typed for one hour at one save per second is 3,600 events; any read that is not by document id (the list, access by user) needs a projection, which forces CQRS on every read (2.6 says that is not acceptable for body, version and access).

### 3.3 Audit-trail completeness

- **Today the trail has gaps:** snapshots miss the states between triggers (at most 10 minutes, or 1 minute after a change of saver, ADR 0010); the domain events, which record who shared, removed or restored what and when, are dispatched and dropped, never stored (ADR 0011); a removed grant is a deleted row (`changeAccess` with `revoke` in `src/infrastructure/adapters/postgres.js`).
- **Event Sourcing would close them:** every save, grant and removal with its actor and time.
- **A cheaper fix for the audit part:** store the existing events in an append-only table in the same transaction (the outbox of P6-D6 would be that table). That gives an audit log without making events the source of truth.

### 3.4 Implementation complexity

Missing today (ADR 0011): event ids, a schema version, an event store, ordering per document. Event Sourcing adds on top: replay in `Document.load` (state becomes a fold of events), snapshots of the event stream, upcasting old event versions, projections for every query, tooling to rebuild them, and idempotent consumers. `src/domain/` and `src/application/` together hold 959 lines today, comments included; the event-sourcing machinery would be a larger body of code than the rules it stores.

### 3.5 Cost of replay at many events per second

- At MVP peak, 4,000 delta messages/s (P2-D3) and 400 saves/s; on average 200 saves/s, about 17.3 million save events a day (200 x 86,400).
- Rebuilding one projection from the start means reading every event ever stored: at 126 TB/year of full-text events (3.1) that is not a routine operation.
- Per document: 1 save/s while typing is 3,600 events per typing hour; with deltas as events, 10/s per typist, 36,000.

### 3.6 How snapshots mitigate it

A snapshot every N events bounds the replay to N. ADR 0010's trigger (at most every 10 minutes per document) would bound the replay to at most 600 events at one save per second. That is the present design plus an event log between snapshots: the snapshots already answer FR3 (history and restore), and the events between them only add the exact intermediate states.

### 3.7 Does Event Sourcing make OT or CRDT easier or harder?

- **Today it is not possible to source the live edits:** deltas are applied only on a matching base hash, they are unordered across replicas, and the authoritative state is the full text of the last successful PUT (ADR 0006: last write wins with 409, no merge, no sequencer). An unordered, non-authoritative stream cannot be the source of truth.
- **OT** needs a single sequencer per document (ADR 0006): an ordered per-document operation log, which is exactly an event stream. Moving to OT brings the event log with it.
- **CRDT** (for example Yjs) keeps its own operation log or state vector; the CRDT update log is the event stream.
- **What gets easier:** the move to OT or CRDT creates an ordered (OT) or mergeable (CRDT) log of text operations, which is most of what an event store for the document body needs. That is why P6-D6 reopens Event Sourcing on the CRDT trigger.
- **What stays hard or gets harder:** that log holds text operations, not domain events: sharing, removal, restore and delete are still separate events with their own store. A CRDT library such as Yjs usually merges and compacts its updates, so keeping a full history means turning compaction off and paying its storage. An OT log must choose between storing operations as sent or as transformed, and the operation format needs its own schema versioning. So Event Sourcing becomes cheaper after the move, not free.

### 3.8 "What did the document look like at 3 pm last Tuesday?"

- **Snapshots (today):** the nearest recorded revision before 3 pm, at most 10 minutes earlier (1 minute after a change of saver), found with U11 `listRevisions` and U12 `getRevision` (ADR 0010).
- **Event Sourcing of saves:** the exact saved state at 3 pm, to within the 1 s save debounce, by replaying to that time. Not the keystroke either, unless deltas were stored, which 3.7 rules out today.

### 3.9 Verdict

**Do not adopt** (P6-D6; pick-never in P6-D7). Snapshots (ADR 0010) and ids-only events (ADR 0011) stay.

- **Trigger:** the 409 metric `doc_save_conflicts_total{shared="true"}` shows collisions are common and forces CRDT or OT (ADR 0006); the operation log comes with it. Roadmap Stage 4 (1M) reaches the same move from the storage side (full-text saves cannot be stored). The other reopening is not a metric: a contract or audit requirement for save-exact history (a new FR).

### 3.10 Justified by trade-offs grounded in edit volume

- **Volume:** 200 saves/s on average at MVP (D1 sizing), 400 at peak; 400 typists x 10 deltas/s = 4,000 delta messages/s (P2-D3).
- **Storage:** about 346 GB/day for full-text save events (assumption) against at most 0.4 TB/year for snapshots (ADR 0010): about 300 times more, for exact history no requirement asks for.
- **Correctness:** the live stream is unordered and not authoritative, so the only events that could be sourced are full saves, the most expensive ones.
- **Reads:** every read would need a projection, and the reads that must be strongly consistent (body, version, access) are the most frequent ones.
- **Gain:** exact history and an audit trail; the audit part is available more cheaply by storing the existing events (3.3).

---

## Analysis 4. Microservices

### 4.1 Services to extract: boundary, data ownership, API contract

At most three services (P6-D6). Documents and revisions are never split.

| Service | Boundary (code today) | Owns (data) | API contract |
|---|---|---|---|
| **Documents** (documents, sharing, revisions) | `src/application/documents.js`, `sharing.js`, `revisions.js`; `src/domain/`; the document routes in `src/web/http/routes/docs.js` | tables `documents`, `document_access`, `revisions` | the REST routes `/api/docs`, `/api/docs/:id`, `.../access`, `.../access/me`, `.../revisions` (C1-C15, unchanged); internal: a batch level lookup (today `levelsFor`); publishes events from an outbox |
| **Real-time** (live) | `src/application/realtime.js` (U14 join, U15 sweep), `src/web/realtime/handlers.js`, `src/infrastructure/adapters/socketio.js`, `redis-fanout.js` | no table: the joined set in memory, the Redis channels; it reads sessions (identity) and document levels (documents) | the socket protocol (`join` ack `{ ok: true }`, `edit`, `saved`, server disconnects); consumes the documents events and the identity session events; calls identity and documents synchronously (4.3) |
| **Identity** | `src/infrastructure/auth-service.js`, `src/infrastructure/adapters/workos.js`, `src/web/http/middleware/session.js`, `src/web/http/routes/auth.js` | tables `users`, `sessions` | `/api/auth/login`, `/api/auth/callback`, `/api/auth/logout`, `/api/auth/me`; internal: session token to user id, email to user id |

Data ownership breaks the foreign keys from the documents tables to `users` (`db/migrations/002_auth.sql`, `db/migrations/005_domain.sql`): `documents.owner_id` (no cascade: today a user who owns documents cannot be deleted), `document_access.user_id` (`ON DELETE CASCADE`), `revisions.saved_by` and `documents.last_saved_by` (`ON DELETE SET NULL`). `sessions.user_id` stays inside identity. Across the boundary these become plain ids, and a user deletion has to reach the documents service as an event that does what the cascade and the set-null do today.

### 4.2 Which first, and on what criterion

**Real-time first, identity last** (P6-D6). The criterion is the least risk for the most independent scaling:
- Real-time **writes no data and owns no table** (P6-D6 amendment). It does read: the socket handshake and U14 join read the session (`sessions.findLive`), U14 loads the whole document, body included, only to decide membership and the edit right (`documents.load`), and the 60 s sweeps read sessions (`liveTokenHashes`) and levels (`levelsFor`); after extraction these become a few synchronous lookups to identity and documents, or a cache of them (4.3); the document lookup can be smaller than today's, since real-time needs only the caller's level. The relay of `edit` deltas itself touches no database. Its effects are already best-effort with a repair (ADR 0011: R2 for a missed `saved`, the sweep for a missed disconnect), and it already scales differently, in sockets and messages rather than rows: 4,000 delta messages/s at MVP peak (ADR 0005) against 400 writes/s (the D1 sizing in `scaling-roadmap.md`).
- Identity has the cleanest code boundary (AuthService, which uses the identity port for WorkOS, ADR 0004), but every request depends on it: extracting it first puts a network call in front of every request for the least gain.
- Documents stays the core that the others are cut away from.

### 4.3 Sync or async for each cross-service interaction

| From -> to | Interaction | Sync or async | Why |
|---|---|---|---|
| any request -> identity | session token to user id | sync (with a short cache) | the answer decides 401 before anything runs (ADR 0004) |
| real-time -> identity | session lookup at the socket handshake and on join (U14 `findLive`) | sync | the connection and the join are refused without a live session |
| real-time -> identity | the 60 s session sweep (`liveTokenHashes`) | sync, one batch every 60 s | the backstop for a missed logout event |
| documents -> identity | email to user id when sharing (U8) | sync | the domain needs the target id before it decides (P4-D7c 7c-2 order) |
| real-time -> documents | level check on join (U14) | sync | the join ack waits for it; a stale answer is a security bug (2.6) |
| real-time -> documents | batch level lookup in the sweep (U15) | sync, every 60 s | one batch call, already one query today |
| documents -> real-time | `saved` after a save or restore | async event | best-effort today, repaired by R2 (ADR 0011) |
| documents -> real-time | disconnect after removal, level change, leave, delete | async event | best-effort today, the sweep is the backstop |
| identity -> real-time | close a session's sockets on logout | async event | the session sweep in `src/web/realtime/handlers.js` is the backstop |

So real-time reads from both other services synchronously (sessions from identity, document levels from documents) but writes to neither. The rule: sync where the caller needs the answer to decide (identity and access checks); async where the effect is already best-effort with a repair (everything the dispatcher sends today, ADR 0011).

### 4.4 One flow traced across services: removing a collaborator (U10)

**Today, in process:**
1. `DELETE /api/docs/:id/access/:userId` -> route in `src/web/http/routes/docs.js` -> U10 `removeCollaborator` (`src/application/sharing.js`).
2. `documents.changeAccess(docId, decide)` opens the transaction and locks the row; inside, `Document.load(state).unshare(...)` decides and records `CollaboratorRemoved`; the adapter deletes the grant row; COMMIT.
3. After the commit, `dispatch(doc.pullEvents())` runs the effect from `src/application/dispatcher.js`: `realtime.disconnectFromDoc(docId, userId)`.
4. The Socket.IO gateway disconnects that user's sockets on the document on both replicas, through the Redis adapter. If the effect throws, it is logged and counted as `app_errors_total{kind="unhandled"}`, the answer is still 204 (P5-D4), and the 60 s access sweep (U15) disconnects the socket later.

**Split across services (P6-D6):**
1. The documents service runs steps 1-2 unchanged, and in the same transaction inserts an outbox row: `CollaboratorRemoved` with an event id.
2. A relay publishes the outbox row to the broker and marks it sent; if the broker is down, the row waits (at-least-once).
3. The real-time service consumes the event, skips an event id it has already handled (idempotent consumer), and disconnects the user's sockets on that document across its instances.
4. The access sweep stays, now calling the documents service's batch level lookup: it closes anything a lost or late event left open.
5. What changes for the user: the disconnect arrives after the relay and broker delay instead of at once; the window in which a removed member can still receive deltas grows from milliseconds to the relay interval. For `saved`, the event must carry the hash of the stored content (today the dispatcher computes `sha256(row.content)` from the write result) or the real-time service must read it back.

### 4.5 How consistency is preserved

- **Inside documents, unchanged:** a save and its revision are one statement (P4-D7b 7b-4; P4-D5 5a), every write one atomic statement or one transaction (ADR 0003). That is why documents and revisions are never split: splitting them would need a saga for every save.
- **Across services, eventual, made reliable:** the outbox row is written in the same transaction as the change, so an event exists if and only if the change committed (ADR 0011's trigger for an outbox); at-least-once delivery plus idempotent consumers by event id; the sweeps reconcile what the events miss.
- **Access stays strongly consistent where it decides:** join and the sweep ask the documents service synchronously (4.3); they never read a cached or projected level.
- **Users across services:** no cross-database foreign key; user deletion reaches the documents service as an event that removes grants, nulls `saved_by` and `last_saved_by`, and decides what happens to owned documents (today the database refuses the deletion; WorkOS-side deletions reach our sessions only through the README runbook, open risk P2-E8).

### 4.6 New infrastructure each extraction needs

- **A message broker** (for example RabbitMQ, Kafka or Redis Streams; not chosen) and an **outbox relay**.
- **Service discovery:** Compose DNS names today; a registry or an orchestrator's DNS once services run on several hosts (ADR 0002 is one host).
- **An API gateway or edge router:** nginx already routes `/api` and `/socket.io/` and applies the rate limits (`nginx/nginx.conf`); it would route per service and could check the session once.
- **Distributed tracing:** none today (ADR 0007 deferred tracing); the request ID `X-Request-Id` (P3-C) is the starting point to propagate as a trace id.
- **Per-service deploy and CI**, and **contract tests between services**, extending the shared contract tests that already run one file against two implementations (ADR 0013).
- **Per-service databases or schemas**, and the loss of the cross-table foreign keys (4.1).

### 4.7 Conway's Law: do six teams' boundaries match the services?

Not as six services. P6-D6 maps teams to the three services: one stream-aligned team each for documents, real-time and identity, plus a platform team (deploy, broker, monitoring) and a client/UX team (`public/`, the client rules R1-R9): five teams. A sixth team does not justify a fourth service, because the only further split on offer (revisions apart from documents) breaks the one-statement save (P4-D5 5a). It would join an existing service; which one is not decided here. With one developer today, the same law argues for one deployable: the team structure is one, so the architecture should be one.

### 4.8 The scale at which microservices pay off

- **Users:** around 10,000 concurrent users is where real-time traffic may need a different instance count than the API (assumption, perspective C, not measured; roadmap Stage 2). P6-D6 answers it first inside the monolith (more replicas, the sharded adapter); extraction of real-time is the roadmap's Stage 3 change (100K).
- **Team size:** several teams changing `src/application/` at once; for example 30-40 developers in five or six teams (assumption, not measured or decided).
- **Deploy cadence:** the full test run takes about 1,410 s (P5-D7 records about 1,411 s, P6-D6 1,409 s), so one machine completes about 2.5 full runs per hour (assumption: runs back to back, no queueing tool). On its own this is a weak argument: about 95% of the run is the stack and load groups, which parallel CI runners or a split suite would shorten without any service split (P3-A, kept by P6-D2). What microservices fix is teams sharing one deploy unit and one release decision, not the length of the test run.

- **Trigger:** primary, team and deploy contention: more than one team blocked on the same deploy, or deploys queueing behind the full run (about 1,410 s `npm test`, about 2.5 runs per hour; assumption) (P6-D6). This is an organizational signal, not a collected metric.
- **Trigger:** secondary, load: roadmap Stage 2-3, real-time needing a different instance count than the API (around 10,000 concurrent users, assumption), visible in the `ws_connections` gauge per replica against the request rate.

---

## Analysis 5. Modular monolith and a closing choice

### 5.1 What the modules would be

Three modules, matching the three service candidates (P6-D7):
- **documents** (documents, sharing, history): `src/application/documents.js`, `sharing.js`, `revisions.js`, `mappers.js`; `src/domain/`; the document routes; the documents and revisions repositories.
- **live** (real-time join, relay, sweep): `src/application/realtime.js`, `src/web/realtime/handlers.js`, `src/infrastructure/adapters/socketio.js`, `redis-fanout.js`.
- **identity** (AuthService, sessions): `src/infrastructure/auth-service.js`, `src/infrastructure/adapters/workos.js`, `src/web/http/middleware/session.js`, `src/web/http/routes/auth.js`; the users and sessions repositories.

Shared, owned by none: `server.js` (composition root), `src/web/app.js`, the error mapper, `src/infrastructure/log.js` and `errors.js`, `src/application/dispatcher.js` (the event channel between modules).

### 5.2 How that differs from "having folders"

- **Today the folders are layers, not modules.** `tests/unit/layers.test.js` checks the direction between layers (web -> application -> domain; infrastructure imports none of them), not between features. Inside `src/application/`, `realtime.js` may import `../domain/document` and `../domain/access-level` freely; nothing stops `sharing.js` from reaching into anything.
- **A module adds a second, vertical rule:** a file in one module imports another module only through its public entry or reacts to its events; never its internals. Enforced like the layer rule, as a new check in `tests/unit/layers.test.js` (P6-D7); not built in Phase 6.
- **What such a rule would flag today:**
  - `src/web/realtime/handlers.js` (live) imports `readToken` and `sha256` from `src/web/http/middleware/session.js` (identity).
  - U14 and U15 in `src/application/realtime.js` (live) call the documents repositories directly (`documents.load`, `levelsFor`) and build a `Document` themselves.
  - U15 calls `AccessLevel.allows` from the domain directly, while the comment in `src/domain/access-level.js` says `Document.can()` is the only reader (the known gap below).
  Under a module rule, live would ask documents through one call (a level check) and identity through one call (a session check): the same calls the real-time service would make over the network (4.3).
- **The public entry differs per module:** documents exposes its use cases (`createApplication`), live its handlers and U14/U15, identity its `AuthService`; the rule names these entries and forbids everything else across modules.
- Folders without a rule erode; a rule that fails the build is what makes them modules (the layer rule already proves this kind of check works, P5-D5).

### 5.3 A useful step toward microservices, or the same thing with stricter rules?

A useful step, and not the same thing:
- **The same:** the boundaries (P6-D6's three services), the public entry per module, events as the only push channel. Building the module rule is the cheap rehearsal: if a boundary is wrong, moving code inside one repository costs a commit, not a migration.
- **Not the same:** no network between modules, one process, one database with foreign keys, one transaction available across modules, one deploy, one test run. None of the infrastructure in 4.6 is needed, and none of the failure modes (partial failure, lag, duplicate events) appear.
- **What it does not give:** independent deploy and independent scaling, the two things microservices are for (P6-D6). So it is the step before extraction, not a substitute: P6-D7 says to build the module rule first when the microservices trigger fires.

### 5.4 Pick-one or pick-never

**Pick-never: Event Sourcing** (P6-D7). No PoC branch; AC4 does not apply.

The detailed why:
1. **No authoritative event stream exists to source from.** Live deltas are applied only on a matching base hash, are unordered across replicas and are not the truth; the full text of the last successful PUT is (ADR 0006). Sourcing them would store a stream that cannot rebuild the document.
2. **The only sourceable events are full saves,** about 346 GB/day at the MVP average (assumption, 3.1), about 300 times the snapshot upper bound, for a precision (save-exact history) no FR asks for; FR3 is met by snapshots at most 10 minutes apart (ADR 0010).
3. **Every read would need a projection,** including body, version and access, which must be strongly consistent (2.6, 2.7). Event Sourcing would force CQRS on exactly the reads where P6-D6 rejects it.
4. **The machinery is missing and large:** event ids, schema versions, a store, upcasting, rebuild tooling (ADR 0011, 3.4), for a system whose domain and application layers are under a thousand lines, comments included.
5. **The audit gap has a cheaper fix:** store the existing events in an append-only table (3.3), which the outbox of P6-D6 provides anyway.
6. **When it would stop being never:** a move to CRDT or OT forced by `doc_save_conflicts_total{shared="true"}` (ADR 0006) brings an ordered operation log, after which Event Sourcing is close to free; or a new requirement for save-exact history.

---

## The three-perspective vote

Three independent runs during the Phase 6 plan, each given the code, the 13 ADRs and the checklist but not the agent's recommendation: A operations and cost, B domain and DDD, C a skeptical interviewer. The decisions are P6-D6 and P6-D7.

| Item | Result |
|---|---|
| CQRS | 3-0 not now; same-transaction projection first; only the list and the revision list may lag; body, version, join, `access/me` strongly consistent |
| Event Sourcing | 3-0 no; deltas unordered and not authoritative; per-save events about 346 GB/day (assumption: full text, MVP 200 saves/s); reopen on a CRDT forced by the 409 metric or a save-exact history requirement |
| Services | 3-0 three services; documents and revisions never split; real-time first (loads no data, effects already best-effort; "loads no data" was false and is replaced by "writes no data, owns no table" in the P6-D6 amendment) |
| Traced flow | 3-0 remove collaborator -> outbox -> broker -> idempotent consumer, sweep as backstop; B adds that `saved` needs `sha256(content)`, so the event carries the hash or real-time reads it back |
| Pay-off trigger | **Disagree:** A deploy contention (1,409 s full run, about 2.5 runs/hour, assumption); B team and load (3+ squads in `src/application/`, about 4,000 typists, assumption); C load first (about 10,000 concurrent, assumption). Resolved in P6-D6: team primary, load secondary |
| Conway | agree "not 6 services"; layouts differ; resolved in P6-D6 |
| Modular monolith | 3-0 yes; modules 2-1 for three (B proposed a separate history module, rejected because of the one-statement save, P4-D5 5a) |
| 5.4 | 3-0 pick-never Event Sourcing |

Not verified in the code and kept as assumptions: about 52 GB/day of deltas, every pay-off user count, about 2.5 full runs per hour. The original 10K pool figure of the vote (about 42 connections in flight by Little's law, against a pool of 40) is no longer the 10K break point: it was replaced by history plus backups in the P6-D5 amendment.

---

## Findings

- **U15 reads the access rule directly (known gap).** `src/application/realtime.js` (U15 `checkLiveAccess`) calls `AccessLevel.allows`, while the comment in `src/domain/access-level.js` says `Document.can()` is the only reader. The rule has a third reader that the comment does not mention. Recorded only; no code change in Phase 6. Fix when runtime code next changes: route U15 through `Document.can()` or correct the comment. A module rule (5.2) would flag it.
- **Read p95 < 200 ms is asserted only at 100 writes/s.** The 400 writes/s run is report-only (`tests/load/load.test.js` lines 3-4 and 441-442), so the design target is never enforced for reads; it is also where the CQRS trigger (2.9) would first show.
- **The load test content is compressible.** It saves `'x'.repeat(...)` (`tests/load/load.test.js` lines 168-170) for 60 s, so the measured write p95 says little about 20 KB of real text and never includes a revision insert (P6-D5 amendment).

---

## Appendix: the items marked "Phase 6 analysis only"

`phase5-summary.md` section 5 marks three items for analysis only. Verdict and trigger for each.

**Rate limiting and CORS.** Verdict: not now beyond the two rate limits that exist in `nginx/nginx.conf`: login and callback per address (P2-S5 A1, ADR 0004) and the share route per session (P4-D7c 7c-5, ADR 0009). The pages and the API are served from one origin through nginx, so the browser needs no CORS headers, and adding them would only widen what other origins may call. A general rate limit would sit at the same edge, per session or per address, answered with 429 by nginx itself (`limit_req_status 429`), so it never reaches the application's error table (ADR 0012) and needs no use case change. Trigger: a non-browser or third-party client of the API (which also reopens the socket channel, ADR 0005), or abuse visible in the metrics (a spike of 4xx or of requests per session).

**A `level` on `GET /api/docs`.** Verdict: not now; the list shape stays `{ id, title, updatedAt }` (ADR 0012 mappers, a stable contract). Adding the level to the list query would extend the second copy of the read rule (ADR 0009) into SQL that also computes levels, kept in step only by the contract test. Trigger: the UI needs the caller's role in the list (a product request); then it comes from the list projection of 2.2, where the command writes the level once.

**An error envelope `{ code, requestId }`.** Verdict: not now; the error bodies are a stable contract, and every HTTP response already carries `X-Request-Id` (C15). Because all errors go through one table (ADR 0012), adding the fields later is one change in one place and additive for clients that ignore unknown fields. Trigger: a client must branch on the error kind beyond the status (for example two different 400s), or support needs users to quote a request id from the page; then it is a contract change for the architect's approval.
