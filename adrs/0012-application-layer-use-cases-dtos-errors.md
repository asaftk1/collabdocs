# ADR 0012: Application layer: one use case per operation, plain DTO mappers, one error table

- **Status:** accepted (Phase 5). In place today.
- **Date of the decision:** Phase 5 (P5-D1, P5-D2, P5-D3, 2026-11-22, with their amendments of 2026-11-22 and 2026-11-23). This record was written in Phase 6 (2026-11-24) from the decision log.
- **Source in the log (`architecture-decisions.md`):** P5-D1 (with the U14 and U15 amendments), P5-D2, P5-D3 (with amendment B1). All fields were confirmed by the architect when they were made; nothing here is DRAFT. The folder and its import rule are ADR 0008 (P5-D5); the dispatcher the use cases call is ADR 0011 (P5-D4); the test freeze that guarded the move is ADR 0013 (P5-D6).

## Context
- **Real context, as recorded:** a course requirement. The Phase 5 worksheet asked for an application layer: every business operation through a use case (P5-FR1); thin route handlers that parse, call one use case and return (P5-FR2, P5-AC1); no domain object in any API response (P5-FR3, P5-AC2); one place that maps errors (P5-FR4, P5-AC4); use cases that import nothing from the web framework and are tested on in-memory repositories (P5-NFR1, P5-NFR3). The shapes were chosen for technical reasons.
- **The starting point (end of Phase 4):** the handlers held the glue: load the Document, ask the domain, write, map the output inline, and catch errors. The audit in `phase5-plan.md` section 2 listed every handler.
- **Nothing observable could change** (P5-AC6): the six response shapes, every status and error body, the status order, the socket acks and the frozen tests (ADR 0013). Several of those shapes had no test pinning their exact key order.
- **No compile-time types** (plain JavaScript): any "DTO" exists only as a convention plus tests.

## Decision
- **One use case per operation that asks the domain to decide (P5-D1):** the classification test is "does it ask the `Document` aggregate or the `AccessLevel` table anything?". Fifteen use cases, created by `createApplication(...)` in `src/application/index.js` and grouped in files like the routes (`documents.js` U1-U5, `sharing.js` U6-U10, `revisions.js` U11-U13, `realtime.js` U14-U15). Each is a factory with its own dependencies returning `async (plainInput) => dto`: load, ask the domain, save, pull the events after the write, dispatch, return.
  - U14 `joinDocument` backs the socket `join` and throws on refusal; U15 `checkLiveAccess` backs the access part of the sweep and returns `{ disconnected }` (amendments).
  - **Not use cases:** login, callback, logout and `/api/auth/me` go through an **AuthService** (`src/infrastructure/auth-service.js`) because they ask the domain nothing; the ops routes (`/healthz`, `/metrics`) each make one call to an infrastructure object (a documented exception); the socket handshake and the edit relay stay in the web layer (the relay loads nothing, so it keeps working when the database is down).
- **Thin routes:** each route in `src/web/http/routes/docs.js` and `auth.js` checks the input format, makes exactly one call, and returns the result (checked by `tests/unit/route-shape.test.js`).
- **DTOs (P5-D2):** inputs are plain objects described by a JSDoc typedef; outputs come from six free mapper functions in `src/application/mappers.js`, each naming its fields, dates as ISO strings: `toDocument`, `toListItem`, `toMyAccess`, `toAccessEntry`, `toRevisionSummary`, `toRevisionDetail`. Use cases never return a domain object. **Characterization first:** golden tests pinning each shape's exact `JSON.stringify` output (key order included) were written and seen passing against the Phase 4 code before anything moved, and are pinned by sha256.
- **Errors (P5-D3):** no inner layer knows HTTP.
  - A new `ApplicationError(code, message, details)` in `src/application/errors.js` with codes `not_found`, `revision_not_found`, `conflict` (`{ currentVersion, shared? }`); the domain keeps `DomainError` with its codes.
  - **One HTTP table** in `src/web/http/middleware/error-mapper.js` maps every `DomainError` and `ApplicationError` code to a status and body; `route()` lets both through (amendment B1). **One socket mapping** in the join handler maps U14's errors to the acks `not_found` / `unavailable`.
  - **Bodies are byte-identical to Phase 4:** no `code`, no `requestId`, no field details. The status order `401 -> 503 -> 401 -> 400 -> 404 -> 403 -> 400 -> 409 -> 503` comes from the pipeline order plus the order of steps inside each use case.
  - The conflict metric is set by the mapper when the conflict carries `shared` (M1), so the PUT route stays parse, call, return.

## Alternatives Considered
All confirmed by the architect when the decisions were made.
- **One service per aggregate** (a `DocumentService` with 13 methods) (P5-D1). Fewer files, but one shared dependency set that every test must build, and it grows with each operation.
- **One use case per domain method.** Very small units, but a handler would call several, against P5-AC1.
- **A service for every route, ops included (a1), or services only where a route orchestrates (a2).** Wrappers that only forward; or the login-state check split between a handler and a service.
- **The sweep passing connections in and ids out (b1), or (docId, userId) pairs (b3).** The disconnect stays in the web layer; or the matching that decides who loses access moves into the adapter.
- **Request and response DTO classes** (P5-D2 B). Named types, but the same JSON with more code, double validation and `instanceof` coupling across layers.
- **One shape per resource** (C). Breaks the frozen list shape and sends every document's content in the list.
- **A `level` field on `GET /api/docs`** (D). List badges and Delete from the list, but breaks a frozen Phase 1-2 test and a Phase 3 pin, and changes the storage port and the SQL.
- **Throw the existing HTTP-carrying error types from use cases** (P5-D3 A). The smallest diff, but HTTP statuses in the application layer and the mapping split in two.
- **New `DomainError` codes for the application cases** (C). One error type, but storage races and missing rows become domain vocabulary.
- **The `{ code, message, requestId }` error envelope** (D). A machine-readable code, but it breaks the clients that read `error` and 74 exact-body assertions in the frozen and Phase 4 tests.
- **The handler copies the conflict flag (M2), or the use case calls a metrics port (M3).** Breaks P5-AC1; or changes a port and two adapters.

## Consequences
All confirmed by the architect when the decisions were made.
- **More small files and more wiring** in `server.js`; U1 and U6 are use cases although they change nothing, because handlers may not hold a repository.
- **Documented exceptions:** the ops routes call infrastructure directly; the edit relay is not a use case; U15 depends on per-replica connection state; the real-time handlers and `requireUser` still hold the session repository.
- **No type safety beyond tests and JSDoc:** six mappers to keep in step with the routes; the golden tests fail on any key reorder, even a harmless one (on purpose).
- **No `level` on the list,** so no badges and no Delete from the list (DEL-1's trigger stays open).
- **No machine-readable error code and no field-level details;** two documented mappings (HTTP table, socket join), not one; conflicts are counted only on the HTTP path; a mistake in the one HTTP table hits every route (the table test guards it).
- **Measured:** paired write p95 0.98x / 1.01x against Phase 4 (ADR 0011).

**Revisit when** (confirmed when the decisions were made):
- a route needs two use cases, or a second entry point (a CLI, a queue consumer, a worker) does not fit the per-operation input;
- a second client (mobile, a public API) needs different shapes, or a client needs to branch on error codes (reopens the error envelope as a versioned contract change), or the UI asks for field-level errors;
- the architect approves list badges or Delete from the list (reopens `level` on `GET /api/docs`);
- the project moves to TypeScript, or a mapper starts holding logic beyond picking and formatting fields;
- the edit relay needs a stored-state check, or the sweep moves to a central worker;
- a non-HTTP entry point saves documents (the conflict metric then needs M3), or a second socket message can fail with these errors.
