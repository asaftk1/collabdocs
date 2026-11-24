# ADR 0008: Layers as folders, ports and adapters, one composition root, import rules checked by a test

- **Status:** accepted (Phase 3; amended by SRC-D1 between Phases 4 and 5; extended by Phase 4 (domain rule) and Phase 5 (application rule, one merged test)). In place today.
- **Date of the decision:** Phase 3 (P3-D1, P3-D2, P3-D3, P3-D5, P3-D6, 2026-11-17); Phase 4 (P4-D7a, 2026-11-19); SRC-D1 (2026-11-22); Phase 5 (P5-D5, 2026-11-22). This record was written in Phase 6 (2026-11-24) from the decision log.
- **Source in the log (`architecture-decisions.md`):** P3-D1, P3-D2, P3-D3, P3-D5, P3-D6, SRC-D1, P4-D7a, P5-D5. All fields of these decisions were confirmed by the architect when they were made; nothing here is DRAFT. What lives inside the domain and application layers is ADRs 0009-0012.

## Context
- **Real context, as recorded:** a course requirement first. Phases 3, 4 and 5 each asked for one software layer (abstraction, domain, application), and the course emphasises software layers; the decisions say so ("the course's emphasis on SW layers", P3-D6, SRC-D1). The *form* of each rule (where the seams are, how they are checked) was chosen for technical reasons.
- **Before Phase 3 the whole backend was one file,** `server.js` (ADR 0001). The count at `296990d`: `pg` used by 9 route handlers plus the session check and the socket code (about 58 lines change on a swap); Socket.IO by 2 handlers plus the socket block (about 85); the WorkOS API by 3 handlers (P3-D1).
- **Phase 3 requirements:** route handlers do not import libraries directly (P3-FR1); cross-cutting concerns are handled once (P3-FR2); unit tests run with no infrastructure in seconds (P3-NFR1, P3-NFR2); a library swap touches one file (P3-NFR3); and no prior test may change (P3-AC4).
- **Phases 4 and 5** added a domain that must not depend on anything (P4-NFR1) and use cases that must not import the web framework (P5-NFR1, P5-AC3).
- **No compiler:** the project is plain JavaScript (CommonJS), so nothing in the language enforces a boundary; only a test can.

## Decision
- **The source tree shows the layers** (P3-D6, amended by SRC-D1 and P5-D5):

  | Path | Layer |
  |---|---|
  | `public/` | presentation (browser pages) |
  | `src/web/` (`app.js`, `http/middleware/`, `http/routes/`, `realtime/handlers.js`, `ids.js`) | web: thin routes, the middleware pipeline, socket handlers |
  | `src/application/` | application: use cases, mappers, `ApplicationError`, dispatcher (ADRs 0011, 0012) |
  | `src/domain/` | domain: aggregates, value objects, events, `DomainError` (ADR 0009) |
  | `src/infrastructure/ports/` | abstraction: the interfaces as JSDoc types (`storage.js`, `realtime.js`, `identity.js`) |
  | `src/infrastructure/adapters/` | adapters, the only files that import a library: `postgres.js`, `socketio.js`, `redis-fanout.js`, `workos.js`, `prometheus.js` |
  | `src/infrastructure/` (`auth-service.js`, `errors.js`, `log.js`) | infrastructure services and cross-cutting types |
  | `server.js` | composition root |
  | root deploy folders (`Dockerfile`, `docker-compose.yml`, `nginx/`, `db/`, `scripts/`, `monitoring/`) | platform |

- **Three seams, two consolidations (P3-D1, P3-D2):** storage (three repositories implemented by one `postgres.js`), real-time (`RealtimeGateway`; the Socket.IO adapter only translates events and calls our library-free handlers) and identity (`IdentityProvider`, results instead of thrown errors). `prom-client` and Redis each sit in one file with no interface of their own. Express is not abstracted: it is the web layer. Each port has a production adapter and an in-memory implementation in `tests/fakes/`, both run against the same contract tests (ADR 0013).
- **Explicit dependency injection (P3-D5):** no container and no framework. `server.js` reads the configuration once, exits 1 on a bad one before listening, builds the adapters, calls `createApplication(...)` and the AuthService, passes them to `createApp(deps)` and the real-time handlers, attaches real-time, listens, and on SIGTERM closes real-time, then storage. It is the only composition root and the only importer of adapters.
- **One middleware pipeline (P3-D3):** request context, access log and metrics on finish, static files, session check and JSON-only per route group, routes that throw typed errors, and one error mapper last.
- **The import rules (P4-D7a, SRC-D1, P5-D5), all checked by `tests/unit/layers.test.js` (12 checks, one mutation check each):**

  | A file in | may import | must not import |
  |---|---|---|
  | `src/domain/` | relative paths inside `src/domain/` only; 16 banned globals (clock, randomness, I/O, scheduling) | everything else, `node:` built-ins included |
  | `src/application/` | `src/application/`, `src/domain/`, `node:crypto` | `src/web/`, `src/infrastructure/` (ports are injected), any library |
  | `src/infrastructure/` | `src/infrastructure/`; libraries only in `adapters/`, one import site each | `src/web/`, `src/domain/`, `src/application/` |
  | `src/web/` | `src/web/`, `src/application/`, `src/infrastructure/errors.js` and `log.js`, and from the domain only `errors.js`; Express only in `app.js` | adapters, ports, any other domain file |
  | `server.js` | anything under `src/`; the only importer of adapters | any library |

## Alternatives Considered
All confirmed by the architect when the decisions were made.
- **Fewer seams (P3-D1 1B):** abstract only `pg` and Socket.IO. Fewest files, but login, callback and logout still know WorkOS shapes, and callback tests still need the HTTP fake.
- **Every library behind a seam (P3-D1 1C).** Uniform, but Redis has no handler call site and `prom-client` already runs in-process, so the extra implementations buy nothing.
- **One `Store` interface for all storage (P3-D2 2B-S),** or **three Postgres files (2C-S).** One big mixed interface every test version must implement; or `pg` imported in three files.
- **A real-time port with the rules left inside the Socket.IO file (2B-R).** Fewer moves, but rules and storage calls in the adapter, not unit-testable.
- **A Facade over the whole login (2B-I).** The simplest handler, but our user mapping and session rules move into the WorkOS file.
- **A small custom container (P3-D5 5B)** or **a DI framework (5C: Awilix, InversifyJS, NestJS).** Hidden wiring behind string names; or a new dependency, TypeScript decorators, or a rewrite away from Express.
- **In-memory implementations under `src/adapters/memory/` (P3-D6 6B)** or **a few top-level files (6C).** Test code shipped in the image; or layers invisible in the tree.
- **Map the layers only, no move; three top-level folders including the deploy files; npm workspaces (SRC-D1).** Layers only in the documents; or at least 9 frozen Phase 1-2 tests and the deploy files change; or a multi-package build far larger than the app.
- **Let the domain use `node:` built-ins or the shared error types (P4-D7a ii, iii).** Opens a door to I/O and randomness; reuses HTTP-flavoured errors.
- **Re-export `DomainError` through the application (P5-D5 N3a)** or **build the application inside `createApp` (W2).** Hides the web layer's one domain dependency; or two composition roots and repositories held by the web layer.
- **One file per use case (P5-D5 L1)** or **one big application file (L3).** 18 files of mostly boilerplate; or about 350 lines mixing four concerns.

## Consequences
All confirmed by the architect when the decisions were made.
- **More structure than the code strictly needs:** one backend file became 36 files under `src/`. Adding a stored field touches the port, the Postgres adapter, the in-memory implementation and the contract file; understanding a handler means jumping from route to use case to port to adapter.
- **Boundaries are checked by text scans, not by a compiler:** `layers.test.js` sees literal `require` calls only; a computed `require` or a dynamic `import()` is left to review. JSDoc port types are not checked at run time; the contract tests catch an implementation that drifts.
- **The `deps` object is wired by hand:** a forgotten field fails only at run time.
- **The identity seam is shaped after the WorkOS redirect flow,** so "swap in one file" holds only for a similar provider. Express is not abstracted, so changing the web framework touches every handler; changing the database also touches `scripts/init-schema.js` and the migrations.
- **"Errors are handled once" holds for HTTP routes only:** `/healthz`, the callback redirects and the socket handlers stay outside the error mapper.
- **Named exceptions:** the web layer imports `src/domain/errors.js`; the application imports `node:crypto`; the real-time handlers and `requireUser` still hold the session repository (P5-D5 amendment D1a).
- **The real-time port adds a hop** on the edit relay; measured in 3c with paired runs, no difference beyond noise.

**Revisit when** (confirmed when the decisions were made):
- the project moves to TypeScript or ES modules (real interfaces; replace the text scans with a dependency checker);
- a second entry point appears (a worker, a second service): it gets its own composition root, or a container pays off; `deps` grows to about 15-20 fields, or forgotten fields keep causing runtime errors;
- a second or different identity provider is planned, the web framework or the database is changed, or Redis is used beyond fan-out;
- an application file passes about 300 lines or a use case needs its own collaborators (split per use case); the web layer needs another domain file;
- the frozen Phase 1-2 tests are retired (then one `platform/` folder becomes possible); a folder ends up holding one small file (merge it).
