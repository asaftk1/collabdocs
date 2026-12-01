# Phase 3 plan (APPROVED 2026-11-17: decisions in `architecture-decisions.md`; diagram, test plan and sub-phases below)

**Status: DONE (3a-3e, 2026-11-17).** The as-built diagram is at the top of `architecture-decisions.md`; how each decision was built is in its **As built** note there; the approvals and notes of section 6 below are recorded as P3-S1 (3a), P3-S2 (3b), P3-S3 (3c) and P3-S4 (3d) and in the As built notes of P3-A, P3-B, P3-C, P3-D2, P3-D3, P3-D4 and P3-D6; the 3e to-do items 1-5 of section 6 are done (P3-C, P3-D3, P3-A, P3-B As built notes; `tests/unit/public-collision.test.js`). Summary: `phase3-summary.md`; history: `phase3-handoff.md`. Sections 0-2 below are the planning record and were not updated afterwards (for example section 0 still shows the DRAFT stage); `architecture-decisions.md` is the source of truth.

Phase 3 = the abstraction layer: same external behavior, better internal structure.
Inputs: the Phase 3 worksheet, `phase2-summary.md`, `architecture-decisions.md`, `server.js` at `296990d`.
Approved decisions are recorded only in `architecture-decisions.md`; this file is the working plan (like `phase2-plan.md`).

How this plan was made (Multi-Perspective + Majority Voting): three independent proposals were generated from
different perspectives (A performance/resilience, B testability/maintainability, C minimalism/YAGNI), each from the
code and the worksheet only. Section 2 shows where they agree (votes) and where they disagree; the recommendation
for each decision follows the majority unless stated otherwise.

---

## 0. Status of the two points decided in principle (2026-11-17)

Both are approved in principle. They are recorded in `architecture-decisions.md` only after the Software Architect
explains the Tradeoff and Revisit when back in their own words.

### P3-A. Suite speed (NFR2): split the suite
- **Choice:** add `npm run test:unit` (no infrastructure, seconds) next to the existing Docker tests. NFR2 is measured
  on the unit suite (daily development). The full `npm test` is not expected to get faster. Existing tests unchanged
  (AC4); only how they are run is organized.
- **Why:** NFR1 (no infrastructure) and NFR2 (faster) cannot both be met by the existing tests, which are black-box
  tests against Docker stacks and must not change (AC4). About 15 min of the full run is Docker startup and the
  monitoring test waiting for `HighErrorRate` (P2-D4), which no refactor removes.
- **Considered:** (1) split, unit suite as the NFR2 measure (chosen); (2) make the full suite faster (parallel stacks,
  shorter alert wait), which touches the existing tests or the alert rule; (3) unit tests only, Docker tests on
  demand, which loses the AC proof on every run.
- **Tradeoff (DRAFT):** the full `npm test` stays about 15 min and stays the only proof of the ACs. A green unit run
  says nothing about SQL, Socket.IO/Redis, nginx or WorkOS wiring, so an adapter bug is found only by the slow suite.
  The in-memory twins are extra code to keep in step with the real adapters (mitigated by the contract tests, D4).
  Two commands to remember instead of one.
- **Revisit when (DRAFT):** (a) a bug reaches the Docker suite (or production) that the unit suite should have caught
  because an in-memory twin behaved differently from the real adapter; (b) the full suite is skipped before commits
  because it is too slow, or it grows past about 20 min; (c) CI is introduced (then the stack groups can run in
  parallel on separate runners).

### P3-B. PUT vs "pure CRUD": generic conditional update
- **Choice:** the repository update takes a generic condition built by the handler (for example
  `{ id, ownerId, version }`), performs one atomic conditional write and returns the updated row or "not updated".
  The repository does not know what ownership means. The PUT stays atomic, so version/409 and C1-C14 are unchanged.

**Problems found before drafting (all four approved by the architect on 2026-11-17; not yet recorded):**
1. **Apply the same generic condition to read and delete, not only update.** GET, DELETE and the list also filter by
   owner inside SQL today (one query each). If only `update` takes a condition, GET and DELETE become
   "fetch, then check the owner in the handler": one more round trip on GET (Performance is ranked first) and a
   check-then-act gap on DELETE. Recommendation: `findOne(where)`, `list(where)`, `updateWhere(where, patch)`,
   `deleteWhere(where)` all take the same kind of condition. This widens P3-B slightly, so it needs your yes.
2. **Socket `join` is one SQL JOIN of `documents` and `sessions` today.** A pure-CRUD repository cannot keep a
   cross-table check. Recommendation: two calls (session still live, then `findOne({ id, ownerId })`). Cost: one
   extra round trip per `join` (not on the edit path, which never touches the database). Same answers as today.
3. **Who bumps the version?** Recommendation: the handler passes the new value in the patch
   (`{ content, version: v + 1 }`) with `version: v` in the condition, so the repository knows nothing about
   optimistic concurrency; the repository sets `updatedAt` itself (storage bookkeeping). Behavior at the integer
   limit stays the same (Postgres rejects the overflow, the handler answers 503 as today).
4. **The condition must not grow into a query language.** Only equality on a fixed, whitelisted set of fields per
   repository; an unknown field throws (a programming error, never a 400).
5. 404 vs 409 still needs a second read after a failed update, exactly as today (failure path only).
6. The in-memory twin must do check-and-write with no `await` in between, so it is as atomic as the SQL statement.

- **Tradeoff (DRAFT):** the ownership rule (`ownerId: req.userId`) is still written in each handler that touches a
  document: list, GET, PUT, DELETE and `join` (5 places), so a change to the rule touches 5 places until Phase 4.
  Handlers must know the storage field names (`ownerId`, `version`). The repository API is slightly "query-like".
  A failed PUT still costs two reads to tell 404 from 409.
- **Revisit when (DRAFT):** (a) Phase 4 introduces the domain layer: the ownership rule moves into one place and that
  place builds the condition; (b) sharing (Phase 4): access is no longer "owner equals user", so an equality
  condition cannot express it (a document-access table or a join is needed); (c) a storage engine without atomic
  conditional writes (compare-and-set) is considered; (d) the condition starts needing anything beyond equality.

---

## 1. Decision 1 count (`server.js` at `296990d`, 884 lines; the whole backend is this one file)

"Files" is 1 for every library, so the count that discriminates is **places** (handlers and functions) and
**lines that would change on a swap** (the import, every call site, and code that knows the library's or API's shapes).

| Dependency | Files importing it | Call sites | Route handlers that touch it directly | Other places | Lines that change on a swap |
|---|---|---|---|---|---|
| `pg` (database driver) | `server.js` (+ `scripts/init-schema.js`, a separate one-shot process) | 19 queries + 3 pool lines (create, `on('error')`, `end`) | **9**: `/healthz`, callback, logout, `/me`, list, create, GET, PUT (2 queries), DELETE | `requireUser`, `startSession`, `mapWorkosUser` (3), socket handshake, `join`, sweep | **≈ 58** (54 query lines + 4) in 15 places |
| `socket.io` (real-time) | `server.js` | ≈ 13 (`new Server`, `io.use`, `io.on`, 2×`join`, `socket.to().emit`, `io.to().emit`, `io.in().disconnectSockets`, 2×`io.of('/').sockets`, `disconnect`, `adapter`, `close`) | **2**: PUT (`saved`), logout (disconnect) | handshake, `join`, `edit`, sweep, `ws_connections` gauge, startup, shutdown | **≈ 85** (handshake and event block ≈ 70 + ≈ 15 scattered) |
| WorkOS API (auth provider; plain `fetch`, no SDK) | none (global `fetch`) | 1 `fetch` + 17 lines that know WorkOS URLs or response shapes | **3**: login (authorize URL), callback (exchange, `user`, `access_token`), logout (logout URL) | `workosCall`, `tokenClaim` | **≈ 60** |
| `prom-client` (monitoring SDK) | `server.js` | 9 metric definitions + 12 uses (request hook 4, `logError` 1, `workosCall` 1, Redis 3, zero-init 3) + render 2 | **1**: `/metrics/prometheus` (callback only indirectly through `res.locals`) | request hook, `logError`, `workosCall`, `setupRedis` | **≈ 75**, but ≈ 58 of them already sit in one block |
| `redis` + `@socket.io/redis-adapter` | `server.js` | 5, all in `setupRedis()` | **0** | startup only | **≈ 62**, already in one function |
| `express` | `server.js` | the framework the handlers are written in | n/a | n/a | not a target (see D1) |
| logging (`console`) | none | 1 (`log()`) | 0 | already one function | 1 |

Ranking by "route handlers coupled" and "lines that change on a swap": **pg ≫ Socket.IO ≈ WorkOS > prom-client > Redis**.
Not counted: `node:crypto`, `node:http` (platform, not off-the-shelf libraries); `socket.io-client` and `pg` in tests.

---

## 2. Decisions D1-D6 (recommended option first)

### Where the three perspectives agree and disagree

| Question | A Perf/Resilience | B Testability | C Minimal | Majority |
|---|---|---|---|---|
| Abstract `pg` | yes | yes | yes | **3/3 yes** |
| Abstract Socket.IO, Redis inside the real-time adapter side | yes | yes | yes | **3/3 yes** |
| WorkOS behind an interface with an in-memory twin | yes | yes | stub function via deps | **3/3 seam**, 2/3 full interface |
| prom-client | Facade + null adapter | Facade, spy | one module, no interface | **3/3 one module**, 2/3 Facade |
| One database file vs three repository files | one module | three files in `pg/` | one `store` | **2/3 one file** (also NFR3) |
| Error types | 6 | 5 | 3 | 5 (see D3) |
| Unknown error in a handler | keep 503 | change to 500 | keep bodies | **2/3 keep today's 503** |
| JSON 404 for unknown routes (`notFound`) | add | add | not mentioned | **rejected by the plan**: today's 404 is Express's default; adding JSON changes behavior |
| Default fixture | in-memory + contract tests | in-memory + contract tests | in-memory + contract tests | **3/3** |
| DI | `createApp(deps)` | `createApp(deps)` | `createApp(deps)` | **3/3** |

### D1. What to abstract (FR1, NFR3, AC1, AC5)

- **Recommended (1A): three interfaces + one Facade.**
  - Interfaces: **storage** (`pg`), **real-time** (Socket.IO, with Redis fan-out behind it), **identity provider** (WorkOS API).
  - Facade: **metrics** (`prom-client`) in one module with domain-named methods.
  - Redis: no interface of its own; its code moves into its own adapter file used only by the real-time adapter.
  - Express: not abstracted (it is the web layer itself; handlers are Express handlers by definition).
  - `scripts/init-schema.js` keeps its own `pg` import: it is a separate one-shot process, not the app; AC5 is scoped to the app (stated in the decision).
  - Advantages: matches the count (top three by handlers coupled); every library ends up imported in exactly one file (AC5); the callback becomes unit-testable without the HTTP fake WorkOS (NFR1).
  - Disadvantages: the WorkOS seam is earned by testability and handler coupling, not by an import (there is no SDK); 4 seams to maintain.
- **1B: two interfaces (pg, Socket.IO); move WorkOS and metrics code into their own files without interfaces.** Advantages: fewest files; literally satisfies AC1 (no WorkOS library exists). Disadvantages: the callback, login and logout handlers still build WorkOS URLs and parse WorkOS responses (3 handlers change on an identity-provider swap, NFR3 fails for identity); callback unit tests still need the HTTP fake (NFR1).
- **1C: abstract all five as full interfaces with in-memory twins, Redis included.** Advantages: uniform. Disadvantages: Redis has 0 handler call sites and one function, metrics already runs in-process with no infrastructure, so twins buy nothing (the worksheet's "abstraction has cost").

### D2. Shape of each abstraction (FR1, NFR1, NFR3)

- **Recommended (2A):**

| Target | Shape | Production adapter (the only file importing the library) | Test implementation |
|---|---|---|---|
| Storage | **Interface ×3** (`DocumentRepository`, `SessionRepository`, `UserRepository`) + `ping()`; **one** Postgres adapter file implements all three | `src/adapters/postgres.js` (`pg`, pool `max: 10`, 2 s connect timeout) | in-memory twin with a fault switch (`down`, `failNext`) and an injectable clock for expiry |
| Real-time | **Interface** `RealtimeGateway`: `attach(httpServer, handlers)`, `toDoc(docId).emit` (all), relay excluding sender, `disconnectSession(tokenHash)`, `connectedSessions()`, `disconnect(socketIds)`, `connectionCount()`, `close()`. Inbound events call library-free real-time handlers (handshake auth, `join`, `edit`). | `src/adapters/socketio.js` (`socket.io`), `src/adapters/redis-fanout.js` (`redis`, `@socket.io/redis-adapter`, all hardening moved byte-for-byte) | in-memory gateway with simulated clients that records emits |
| Identity provider | **Interface** `IdentityProvider`: `authorizationUrl({ provider, state, redirectUri })`, `exchangeCode(code)` returning `{ ok, user, sessionId }` or `{ ok: false, reason: 'invalid_code' | 'unavailable' }`, `logoutUrl(sessionId, returnTo)` | `src/adapters/workos.js` (`fetch`, 3 s timeout, its own duration metric) | in-memory provider; the HTTP fake WorkOS stays for the Docker tests and drives the real adapter |
| Metrics | **Facade** `Metrics`: `recordHttp`, `recordLogin`, `countError(kind)`, `countPubsubError`, `recordWorkosCall`, `setConnectionSource(fn)`, `render()` | `src/adapters/prometheus.js` (`prom-client`, same names, labels, buckets, own registry) | the real Facade with a fresh registry per app (in-process, no infrastructure) |

  Draft core APIs above need your approval one by one (ownership rule 2); the exact method lists go into the spec.
  - Advantages: interfaces where there is state or I/O; one file per library (AC5); twins only where a test needs one.
  - Disadvantages: the in-memory twins can drift from the real adapters (handled by the contract tests in D4).
- **2B: Facade for everything** (one `Infrastructure` object with all methods). Advantages: one dependency to inject. Disadvantages: a god object; swapping one technology means editing a shared file (NFR3 weaker); unclear layer boundaries on the board.
- **2C: Strategy (several implementations chosen at runtime by configuration).** Advantages: could run the app on the in-memory store locally. Disadvantages: nothing varies at runtime in production; adds a selection mechanism nobody uses (the composition root already chooses).
- Rejected for every target: direct usage (it is what we have; it fails FR1 for pg, Socket.IO and WorkOS).

### D3. Cross-cutting concerns (FR2, NFR1, AC2)

- **Concerns (recommended 3A):** request correlation, structured logging, centralized error handling, response timing (as a log field and metric, as today; no new timing header).
- **Request ID:** taken from an inbound `X-Request-Id` if it matches a safe pattern (so nginx can supply one later), else `crypto.randomUUID()`. Returned as an `X-Request-Id` response header (**new contract item C15, additive**). Added to the log lines written during the request; whether the access line carries it is the logging choice below. **Not** added to error bodies: `{ error }` bodies are compared with `deepEqual` in Phase 1/2 tests and stay byte-identical.
- **Pipeline order:**
  1. request context (request ID, start time)
  2. access log + timing + HTTP metrics on `finish` (the existing hook, moved intact: the `X-Probe` skip, the `/healthz` and `/metrics` not counted, `/metrics/prometheus` neither logged nor counted, route templates as labels, `res.locals.loginResult` / `workosMs` for NFR1)
  3. static files
  4. per route group: session check (401 → 503 → 401, unchanged) → JSON-only (415) → body parser
  5. routes (they throw typed errors instead of writing error responses)
  6. error mapper (last): body-parser 400/413 as today; typed errors to today's exact status and body; unknown errors keep today's behavior (503 `Storage unavailable`, `app_errors_total{kind="storage"}`, see the votes)
  - No JSON `notFound`: unknown paths keep Express's default 404 (behavior unchanged).
- **Error types:** `AppError` (base: status, body), `ValidationError` (400, message), `UnauthenticatedError` (401), `NotFoundError` (404 `Document not found`), `ConflictError` (409 with `currentVersion`), `StorageUnavailableError` (503; the Postgres adapter translates every driver error into it, so no handler sees a `pg` error). No `ForbiddenError`: another user's document is a 404 by contract C3. The callback's redirects (`/login.html?error=<reason>`) are outcomes, not errors, and stay in the handler.
- **Deferred:** rate limiting (stays in nginx), CORS (same-origin only), security headers, request validation (Phase 5), tracing/OpenTelemetry, log-level configuration, nginx generating the request ID, request ID on socket events.
- **Access-log fields (an architecture choice, not a requirement):** no worksheet sentence requires `requestId` or `userId` on the access line. FR2 and AC2 require request correlation, structured logging and error mapping to be handled once and visible in the request lifecycle; "JSON to stdout with request ID, user, method, path, status, duration" is how Decision 3 describes a *candidate*. (An earlier draft of this plan called this a requirement conflict; that was wrong.) `tests/api/observability.test.js:175` asserts the exact key set of every access line (`durationMs, instance, level, method, path, status, ts`), so adding a field to that line changes a prior test.
  - **3-ii (chosen by the architect on 2026-11-17; not yet recorded): access line unchanged.** The request ID is in the `X-Request-Id` header and on the other log lines written during the request (`storage error`, `WorkOS unreachable`, ...). Zero prior-test change (AC4 strictly met).
  - **3-i: add `requestId` and `userId` to the access line** and change that one assertion (C16, needs your approval). Full correlation from one line; costs a prior-test change the worksheet calls a hard fail unless argued.
  - (3-iii, rejected: a second log line per request carrying the ID.)

### D4. Test fixture strategy (NFR1, NFR2, AC3)

- **Recommended (4A): in-memory implementations as the default fixture (3/3 votes),** plus:
  - **Shared contract suites**: one file per interface exporting `run(factory)`. `test:unit` runs it against the in-memory twin; a new Docker test runs the **same file** against the real Postgres adapter (and the real WorkOS adapter against the HTTP fake). Drift between twin and adapter fails a test. Cases: conditional write race, whitelisted condition fields, expiry boundaries, unique-email conflict, idempotent user creation, `ANY` bulk session lookup.
  - Fault switch in the twins (`down`, `failNext`) for the 503 paths (Resilience).
  - `node:test`'s built-in `mock` only for one-off spies; no sinon, no jest (no new dependency).
  - Handler tests start `createApp(fakes)` on an ephemeral loopback port in-process (no Docker, no external network).
- **4B: per-test mocks/stubs (sinon, `mock.method`) as the default.** Advantages: precise control of each call. Disadvantages: tests encode call shapes and break on refactor; every test re-describes the database behavior; drift is invisible.
- **4C: Testcontainers.** Advantages: closest to production. Disadvantages: violates NFR1 (needs Docker) and NFR2 (seconds per container); the existing Docker suite already plays this role.
- When the alternatives fit: 4B for a single rare failure that the twin's fault switch cannot express; 4C-like real infrastructure stays in the existing Docker tier and the new contract run.

### D5. Dependency injection (NFR1)

- **Recommended (5A, 3/3 votes): explicit `createApp(deps)` factory.** `server.js` stays the entry point (the Dockerfile and the observability test start it) and becomes the composition root: read configuration, `configError()` exit 1 before listening, build the real adapters, `createApp`, attach real-time, listen, SIGTERM order unchanged (`realtime.close`, then storage `close`, then exit). Dependencies are built once at startup, never per request.
  - Advantages: no magic, greppable, no new dependency, tests pass fakes in one line.
  - Disadvantages: the `deps` object grows by hand; nothing stops a global from leaking back (guarded by the AC1/AC5 import test).
- **5B: a small custom container** (`register` / `resolve`). Advantages: one place to look up dependencies. Disadvantages: hides wiring for 5 dependencies; one more concept to explain.
- **5C: a framework (Awilix, InversifyJS, NestJS).** Advantages: lifetimes, scopes. Disadvantages: new dependency and learning cost; NestJS would replace Express (a rewrite, not a refactor).

### D6. Module layout and layer of each component (FR1, NFR3; required because layers are architecture decisions)

- **Recommended (6A):**
  - `server.js`: composition root (process lifecycle)
  - `src/app.js`: `createApp(deps)`, the middleware pipeline
  - `src/http/middleware/`: request context, access log, session check, JSON-only, error mapper (cross-cutting)
  - `src/http/routes/`: `docs.js`, `auth.js`, `ops.js` (handlers; the ownership rule stays here)
  - `src/realtime/handlers.js`: handshake auth, `join`, `edit`, session sweep (library-free)
  - `src/errors.js`, `src/log.js`
  - `src/adapters/`: `postgres.js`, `socketio.js`, `redis-fanout.js`, `workos.js`, `prometheus.js` (the only files that import a library)
  - `tests/fakes/`: the in-memory twins (not shipped in the image)
  - `tests/unit/`, `tests/contract/`
  - Interfaces are documented as JSDoc typedefs next to the contract suites (JavaScript has no interface keyword; the contract suite is the executable interface).
  - The Dockerfile gains `COPY src ./src` (an image change, behavior unchanged).
- **6B: twins under `src/adapters/memory/`.** Advantages: both implementations side by side (nice on the board). Disadvantages: test code shipped in the production image.
- **6C: keep everything in a few top-level files** (`app.js`, `store.js`, `realtime.js`...). Advantages: fewer folders. Disadvantages: layers are not visible in the tree, which is the point of this course phase.

### Contract changes this plan proposes (each needs approval)
- **C15:** every HTTP response carries `X-Request-Id` (additive header).
- **C16 (only with 3-i):** the access log line gains `requestId` and `userId`.
- None to routes, bodies, status codes, cookies, redirects, socket messages or metric names.

---

## 3. Draft target architecture diagram (cumulative, Phase 3 additions in teal), updated for P3-D1 to P3-D6

Changes from the approved as-built diagram: the two app replicas are drawn as one box (same image) with their new
internal layers, one subgraph per layer folder (P3-D6); everything outside the app is unchanged. Metrics has no seam
(P3-D1), so `prometheus.js` is used directly by the pipeline. Fills show the phase that built a component; the
Phase 2e change markers are dropped to keep the board readable (they stay in git history).

```mermaid
flowchart TB
  user([User])
  operator([Operator])

  subgraph PRES["Presentation layer: browser"]
    login["login.html"]
    idx["index.html<br/>own documents list"]
    doc["doc.html<br/>editor, autosave, R1-R6"]
  end

  subgraph EXT["External identity (SaaS, HTTPS)"]
    workos["WorkOS AuthKit"]
    google["Google OAuth"]
  end

  subgraph EDGE["Edge layer"]
    nginx["nginx 1.27<br/>proxy, failover, WebSocket,<br/>auth rate limit"]
  end

  subgraph APP["Application: app1 + app2 (same image, Node 22, stateless)"]
    root["server.js: composition root<br/>config once, builds adapters,<br/>createApp(deps), start/stop order"]
    subgraph WEB["Web layer: src/app.js, src/http, src/realtime (no library imports)"]
      mw["Middleware pipeline<br/>1 request ID, X-Request-Id header<br/>2 access log + timing + metrics<br/>3 static  4 session check, JSON-only<br/>5 routes  6 error mapper"]
      routes["Route handlers<br/>/api/docs, /api/auth/*, /healthz, /metrics<br/>throw typed errors; ownership rule here"]
      rth["Real-time handlers<br/>handshake, join, edit, sweep"]
    end
    subgraph PORTS["Abstraction layer: src/ports (our interfaces)"]
      repo["Document / Session / User<br/>Repository (generic conditions)"]
      gw["RealtimeGateway"]
      idp["IdentityProvider"]
    end
    subgraph ADP["Adapters: src/adapters (the only library imports)"]
      pga["postgres.js<br/>pg Pool"]
      sio["socketio.js<br/>Socket.IO"]
      rfo["redis-fanout.js<br/>redis + redis-adapter"]
      wos["workos.js<br/>fetch, 3 s timeout"]
      pma["prometheus.js<br/>prom-client (module, no seam)"]
    end
  end

  subgraph DATA["Data layer"]
    pg[("PostgreSQL 16<br/>documents, users, sessions")]
    redis[("Redis 7<br/>pub/sub, soft dependency")]
  end

  subgraph OPS["Operations"]
    schema["schema migrations 001-004"]
    backup["backup, hourly pg_dump"]
    prom["Prometheus"]
    am["Alertmanager"]
    graf["Grafana"]
  end

  user --> PRES
  user -- "HTTPS sign-in" --> workos
  workos --> google
  login -- "HTTP" --> nginx
  idx -- "HTTP + cookie" --> nginx
  doc -- "HTTP + WebSocket + cookie" --> nginx
  nginx -- "HTTP" --> mw
  nginx -- "WebSocket" --> sio
  root -- "createApp(deps)" --> mw
  mw --> routes
  mw -- "metrics" --> pma
  sio -- "events" --> rth
  routes --> repo
  routes -- "saved, disconnect" --> gw
  routes --> idp
  rth --> repo
  repo -. "implemented by" .-> pga
  gw -. "implemented by" .-> sio
  idp -. "implemented by" .-> wos
  sio -- "Socket.IO adapter" --> rfo
  pga -- "SQL" --> pg
  rfo -- "pub/sub" --> redis
  wos -- "HTTPS API" --> workos
  schema -- "DDL" --> pg
  backup -- "pg_dump" --> pg
  prom -- "scrape /metrics/prometheus<br/>internal network, each replica" --> mw
  prom --> am
  graf -- "PromQL" --> prom
  operator --> graf

  classDef p0 fill:#e8f0fe,stroke:#4a6fa5,color:#000
  classDef p1 fill:#e6f4ea,stroke:#3b7d4f,color:#000
  classDef p2 fill:#fde8d7,stroke:#c0612b,color:#000
  classDef p2e fill:#efe4fb,stroke:#6b3fa0,color:#000
  classDef p3 fill:#d9f2ef,stroke:#00796b,stroke-width:2px,color:#000
  class idx,doc p0
  class nginx,pg,schema,backup p1
  class login,redis,prom,am,graf,operator p2
  class workos,google p2e
  class root,mw,routes,rth,repo,gw,idp,pga,sio,rfo,wos,pma p3
```

Diagram notes:
- Legend: fill = the phase that built the component (blue 0, green 1, orange 2, purple 2e, **teal new in Phase 3**).
- Dotted arrows "implemented by" = an interface and its production adapter (P3-D2). Solid arrows = calls or protocols.
- Prometheus scrapes each replica directly on the internal network, not through nginx (nginx answers 404 for
  `/metrics/prometheus`).
- Not shown: the in-memory implementations and contract tests (`tests/`, never shipped, P3-D6), `scripts/init-schema.js`
  (keeps its own `pg`, P3-D1), `wipe-data.sh`, `BACKUP_DIR`, the `/_replica` test paths.
- Checked: renders with Mermaid 10.9.1.

---

## 4. Test plan (updated for P3-A to P3-D6)

Every AC gets at least one automated test that runs from a clean checkout. Every new test of a risky behavior gets a
mutation check (break the code on purpose, see the test fail, restore). Tiers: **unit** = `npm run test:unit`
(no infrastructure, P3-A, P3-D4); **Docker** = the existing stack tiers plus new files.

| AC / item | Test (all new unless stated) | Tier | Mutation check |
|---|---|---|---|
| AC1 no library in a route handler | `tests/unit/architecture.test.js`: scans `require` calls in `server.js` and `src/`; no library (`pg`, `socket.io`, `redis`, `@socket.io/redis-adapter`, `prom-client`) outside `src/adapters/`, no `fetch(` outside `workos.js`; `server.js` may require adapters, never a library. `scripts/` is out of scope (P3-D1) | unit | add `require('pg')` to `src/http/routes/docs.js` → fails |
| AC2 request ID (P3-C) | `tests/unit/middleware.test.js`: an ID is generated; a valid inbound `X-Request-Id` is reused; a malformed one is replaced; the header is set (C15); the same ID appears on an error line of that request; **the access line keeps exactly its seven keys** | unit | remove the request-context middleware → fails; add `requestId` to the access line → fails |
| AC2 error mapping (P3-D3) | same file: each error type → today's exact status and body; unknown rejection in a route → 503 `Storage unavailable` + `kind=storage`; unknown error elsewhere → 500 `Internal error` + `kind=unhandled`; body parser 400/413; status order 401 → 415 → 400 through the pipeline; Express's default 404 kept | unit | map `NotFoundError` to 400 → fails; make unknown route errors 500 → fails |
| AC2 not duplicated | `architecture.test.js`: files under `src/http/routes/` contain no `console.`/`log(`, no `res.status(4xx/5xx)`, no try/catch around storage calls | unit | put `res.status(404).json(...)` back into a handler → fails |
| AC3 in-memory implementations | `tests/contract/*.contract.js` run on `tests/fakes/` (P3-D4 cases: conditional write and race, allowed condition fields, expiry with the fake clock, `null` on email conflict, user-creation race, bulk session lookup, fault switch) | unit | the fake's `updateWhere` ignores `version` → fails |
| AC3 handlers on fakes | `tests/unit/handlers-docs.test.js`, `handlers-auth.test.js`: `createApp(fakes)` on 127.0.0.1 (P3-D4); the 401 → 503 → 401 order with the fault switch; PUT 404 vs 409 second read (P3-B); callback outcomes with the in-memory identity provider | unit | PUT answers 409 without the second read → the "another user's document" case fails |
| AC3 real-time handlers | `tests/unit/realtime-handlers.test.js` on the in-memory gateway: handshake order (Origin, cookie, storage, session), `join` ownership (two calls, P3-B), `edit` validation and relay, sweep disconnects only dead sessions and nobody when storage is down | unit | sweep disconnects on a storage error → fails |
| AC3 anti-drift | `tests/stack/contracts.test.js`: the **same** contract files against real Postgres in the test stack; the WorkOS adapter against the HTTP fake | Docker | the Postgres adapter drops the `version` condition → fails (and the existing 409 tests fail) |
| AC4 prior tests unchanged | the whole existing `npm test` (`DEPLOY_SOURCE=worktree`), plus `tests/unit/prior-tests-unchanged.test.js`: `git diff --quiet 296990d -- tests/api tests/stack tests/load tests/docs tests/helpers tests/compose.test.yml tests/workos`, **no exceptions** (P3-C). `tests/run.js` (the runner) is not in the list; its change is reviewed | unit + Docker | edit any prior test → fails |
| AC5 one import site | `architecture.test.js`: each library is required in exactly one file (`pg` → `postgres.js`, `socket.io` → `socketio.js`, `redis` and `@socket.io/redis-adapter` → `redis-fanout.js`, `prom-client` → `prometheus.js`) | unit | import `prom-client` in `src/log.js` → fails |
| C15 through nginx | `tests/stack/request-id.test.js`: `X-Request-Id` on a response through nginx; the same ID on the app's error line | Docker | header removed → fails |
| NFR2 | the runner prints the unit-suite time; recorded in the handoff against the Phase 2 full run (≈ 15 min). A generous limit (30 s) fails the run, so timing noise does not make it flaky | unit | n/a (measurement) |
| P2 edit path (P3-D2 trigger) | existing `api/realtime.test.js` p95 < 500 ms; the measured p95 is recorded before (Phase 2) and after 3c | Docker (existing) | n/a (measurement) |

Behavior-preservation checklist (reviewed per sub-phase; mostly covered by the existing tests): pool options and its
error log; probe/log/metric skip rules; route-template labels on `finish`; `loginResult`/`workosMs`; `/healthz` 1 s race
outside the error mapper; the callback checks storage before WorkOS; WorkOS 3 s < nginx 5 s; logout disconnects sockets
before the delete; `saved` emitted after the write, never awaited; broadcast to all (`saved`) vs relay excluding the
sender (`edit`); handshake order; the sweep's single bulk lookup; the gauge reads the live connection count; the Redis
hardening (offline queue off, queue bound 1000, backoff, PING watchdog, patched publish/subscribe, 10 s log throttle);
log line key order `{ts, level, instance, ...}`; SIGTERM order; metric names, labels and buckets byte-identical.

Runner: `npm run test:unit` = `node --test tests/unit tests/contract` (no stack). `npm test` runs the unit suite first
(fails fast), then the existing groups exactly as today, plus the two new Docker files.

---

## 5. Sub-phases (in order; the full suite passes at the end of each; commit only when you say so)

Per sub-phase (Plan-then-Execute; Generator + independent Reviewer): implement, run `test:unit`, have a fresh reviewer
subagent check the diff against the behavior-preservation checklist without seeing my reasoning, fix, run the full
`DEPLOY_SOURCE=worktree npm test`, report with "Decisions that need your approval" first, then commit on your word.

1. **3a Pipeline and composition root (P3-C, P3-D3, P3-D5, P3-D6).** `src/` folders; `server.js` as composition root
   (configuration once, start/stop order); `createApp(deps)`; `errors.js` and the error mapper with the two unknown-error
   paths; request context and `X-Request-Id` (C15); access log moved intact; `log.js` writing the ID on the request's
   other lines; routes split into `src/http/routes/`. In 3a the routes still receive the raw pool and Socket.IO server
   through `deps` (temporary; removed in 3b-3d). `test:unit` and the runner change; AC2 middleware tests; AC4 guard;
   Dockerfile `COPY src ./src`.
2. **3b Storage (P3-B, P3-D2 storage, P3-D4).** `src/ports/` storage interfaces; `postgres.js` (driver errors →
   `StorageUnavailableError`); `tests/fakes/` storage with fault switch and clock; contract files (unit and Docker); every
   handler and the real-time handlers moved to repositories with generic conditions.
3. **3c Real-time (P3-D2 real-time).** `RealtimeGateway`; `socketio.js`; `redis-fanout.js` (hardening moved byte for byte);
   library-free real-time handlers; in-memory gateway; real-time handler tests; edit-path p95 recorded against Phase 2.
4. **3d Identity and metrics (P3-D1, P3-D2 identity).** `workos.js` and the in-memory provider; contract run against the
   HTTP fake; `prometheus.js` module; login, callback and logout handler tests.
5. **3e Verification and documentation.** AC1/AC5 import test enforced (it is a pending test until 3d); mutation checks;
   full suite; NFR2 measurement; as-built diagram for your approval; `phase3-summary.md` and the handoff.

Order rationale: 3a first because every later step plugs into the factory and the pipeline; storage before real-time
because the real-time handlers need the session and document repositories; identity and metrics last because they are
the smallest and depend on the pipeline's metric hook.

---

## 6. Added during 3a (approved by the architect on 2026-11-17)

Sub-phase 3a is committed (`b9f0f7f`). The architect approved two choices in the 3a report and added the items
below to 3e, plus one standing rule for 3b-3e.

### Approved in the 3a report
- **Inbound request ID pattern (C15 detail):** an inbound `X-Request-Id` is reused only if it matches
  `^[A-Za-z0-9._-]{1,128}$`; anything else, including a repeated header, gets a new UUID.
- **Static files before the ops routes:** the approved P3-D3 order is kept (step 3 static, step 5 routes), so
  `express.static` now runs before `/healthz`, `/metrics` and `/metrics/prometheus` (in Phase 2 it ran after them).

### To do in 3e
1. **Document that the inbound request ID is not trustworthy.** nginx passes the client's `X-Request-Id` through, so
   any client can choose it. The pattern prevents log injection, not a client faking a correlation ID.
2. **Add a `public/` collision test** (unit tier): it fails if `public/` ever contains a file or folder that collides
   with `/healthz`, `/metrics` or `/metrics/prometheus` (static files would answer before the route). Record the
   risk in the 3e documentation.
3. **Document the AC4 guard's limits** (`tests/unit/prior-tests-unchanged.test.js`): it needs git with commit
   `296990d` in its history (a tarball or shallow clone fails with a clear message); it compares tracked files only,
   so a new untracked file in the guarded folders is not detected; the existing clean-checkout test does not run
   `test:unit` (it is a prior test and cannot change).

4. **Document the change to the AC4 guard (approved in 3b, option a).** The guard now runs
   `git diff --no-renames --diff-filter=DMRT 296990d -- <guarded paths>`: it reports a prior file that was
   deleted, modified, renamed or changed type, and ignores files added since `296990d`, so new Phase 3 tests may
   live in the guarded folders (`tests/stack/contracts.test.js`, later `tests/stack/request-id.test.js`). Mutation
   checks in 3b: editing, deleting and renaming a prior test (also a staged `git mv`) and editing a prior helper each
   made it fail; an added file passed.

5. **Document the PUT-at-the-limit case as another example of the P3-B tradeoff** (version knowledge moves to the
   handlers). Because the handler passes `version: v + 1`, `PUT` with `version: 2147483647` sent 2147483648, which
   Postgres rejects even when no row matches: the answer became 503 where Phase 2 answered 404 (missing or someone
   else's) or 409 (stored version differs). Found by a 3b unit test and the reviewer, confirmed by the Postgres
   contract run. Fixed in 3b (option a): at the limit the PUT handler skips the write and only does the
   owner-conditioned read (null → 404, different version → 409, equal → 503 `integer out of range`, as in Phase 2),
   covered by a unit test with two mutation checks.

### Approved in 3b
- **PUT at version 2147483647, option (a):** Phase 2 answers restored exactly (item 5 above).
- **`tests/fakes/test-app.js`:** a shared test-only helper beyond the approved file list, approved.
- **AC4 guard, option (a):** check only the prior files (`--diff-filter=DMRT`), added files allowed (item 4 above).
- **An empty condition throws** a programming error (ends as 503, never 400), like an unknown field (P3-B).

### 3c: edit-to-peer p95 before and after (P3-D2 real-time trigger)
Measured with the existing `tests/api/realtime.test.js` (100 edits at the 100 ms cadence; `crossPeer` = a peer on
the other replica, `nginxPeer` = a peer through nginx), on this machine, each block on one freshly built test stack,
5 runs per block. Values are the p95 of each run, in ms.

| Block | Code | crossPeer p95 | nginxPeer p95 |
|---|---|---|---|
| A (first, separate) | before (`6c55864`) | 5.1, 5.1, 5.5, 2.5, 2.4 | 3.7, 3.5, 5.5, 1.7, 2.4 |
| B (first, separate) | after (3c) | 7.2, 6.4, 6.3, 6.3, 6.1 | 5.4, 4.9, 6.4, 4.8, 6.1 |
| Round 1 (interleaved) | before | 7.3, 6.6, 6.5, 6.3, 6.9 | 5.3, 6.8, 6.7, 4.7, 6.9 |
| Round 1 (interleaved) | after | 6.9, 7.0, 6.2, 6.1, 6.7 | 5.3, 7.2, 6.4, 4.7, 6.8 |
| Round 2 (interleaved) | before | 7.5, 7.1, 6.9, 6.7, 6.5 | 5.6, 4.9, 6.7, 4.6, 6.4 |
| Round 2 (interleaved) | after | 7.3, 6.7, 7.1, 6.3, 7.0 | 5.2, 6.5, 7.0, 4.9, 7.1 |

Conclusion: the first two blocks, measured about 20 minutes apart, differed by 1-2 ms, but the interleaved rounds
(before and after alternated on the same machine state) give the same median: crossPeer 6.8 ms before and 6.8 ms
after (10 runs each), nginxPeer 6.0 ms before and 6.45 ms after. The difference between blocks A and B was machine
state, not the extra handler hop, which is within run-to-run noise at this scale (budget: p95 < 500 ms). The P3-D2
real-time revisit trigger ("the extra hop hurts performance") is not met.

### 3c: Socket.IO wiring covered only by the Docker tests
The in-memory gateway copies the gateway rules; the Socket.IO wiring itself (`src/adapters/socketio.js`) is tested
only by the existing Docker tests. Docker mutation checks in 3c (api `realtime`, `realtime-auth`, `ui-realtime`):
relaying an edit to the sender too (`io.to` instead of `socket.to`) failed 1 test; a handshake rejection without
`data.code` failed 2; sending the ack before joining the room failed 6. 3e may add a small adapter-level test.

### Approved in 3d
- **`exchangeCode` failure `cause` (extension of the approved P3-D2 shape):** `{ ok: false, reason: 'unavailable',
  cause: { error } | { status }, durationMs }`. The adapter writes no log line; the handler writes Phase 2's two lines
  (`WorkOS unreachable` with the error, `WorkOS answered with an error` with the status) with the request ID.
  **To do in 3e:** record it in the P3-D2 documentation as an extension of the approved shape.
- **`src/ids.js`** holds `uuidPattern` only; `src/http/routes/docs.js` and `src/realtime/handlers.js` import it
  (the 3c reviewer's nit: the real-time rules no longer depend on an HTTP route file).

### 3d notes for 3e
- **One extra test-only file beyond the approved list: `tests/unit/workos-adapter.test.js`.** It drives the real
  WorkOS adapter with an injected `fetch` (no network) and checks, at the source level, that the adapter never
  logs or touches the request/response. It exists for the mutation check the architect asked for ("the adapter writes
  to the log or uses `res.locals`"), which no other test could catch, since the behavior stays the same.
- **Latent oddity kept as it was (not fixed, zero behavior change):** `GET /api/auth/login?provider=toString` (or
  any other built-in object key) is accepted because the provider lookup uses a plain object; WorkOS then gets a
  meaningless provider value. Phase 2 behaved the same. A candidate fix for a later phase (input validation, Phase 5).

### Standing rule for 3b-3e: the api startup-timeout flake
In the first full 3a run, two api tests (`crud.test.js` "a database failure returns 503 and the app still starts",
`observability.test.js` "/healthz returns 503 within about a second...") timed out waiting 5 s for a spawned
`server.js` to print its startup line, and the client test `ui-realtime.test.js` "review 2" failed. They did not
reproduce: the api group passed 89/89 twice on a fresh stack and the second full run passed every group; startup
measured about 230 ms for both the new and the Phase 2 `server.js`. **If this flake appears again in 3b-3e, tell the
architect at once and investigate before continuing.**
