# Phase 3 summary (input for Phase 4)

Sources of truth: `architecture-decisions.md` (every decision in the 5-field format, the Phase 3 requirements, contract change C15, each Phase 3 decision's **As built** note, the sub-phase choices P3-S1 to P3-S4, and the **approved as-built cumulative diagram** at the top of the file). Sub-phase history, verification runs and working notes: `phase3-handoff.md`. Plan and option analysis: `phase3-plan.md` (section 6 holds the approvals and notes collected during 3a-3d). Together with `architecture-decisions.md`, this file is the sole input for a fresh Phase 4 session. It keeps "proven by a test" and "assumed" apart.

## 1. Requirements (Phase 3)
In Phase 3 documents, FRn/NFRn mean Phase 3 ids; Phase 2 ids carry the prefix P2-.

| Id | Requirement | How it is met |
|---|---|---|
| FR1 | Route handlers do not import off-the-shelf libraries; all access goes through our abstractions | Storage, real-time and identity behind interfaces (`src/ports/`), libraries only in `src/adapters/` (P3-D1, P3-D2, P3-D6); import scan test (AC1) |
| FR2 | Cross-cutting concerns handled once in a middleware pipeline | Request context, access log/timing/metrics, static, session/JSON/body, routes, error mapper (P3-C, P3-D3); typed errors; source check that routes do not log or map errors |
| FR3 | External API behavior unchanged; all Phase 1 and Phase 2 tests pass | Only additive C15 (`X-Request-Id`); full suite green after every sub-phase; AC4 guard; a fresh reviewer per sub-phase checked behavior old vs new |
| NFR1 | Unit tests run with no real infrastructure | In-memory implementations and `createApp(fakes)` on 127.0.0.1 inside the test process (P3-D4, approved NFR1 reading) |
| NFR2 | The suite is faster than at the end of Phase 2 (measured on the unit suite, P3-A) | `npm run test:unit`: 77 tests, median 569 ms, max 614 ms over 10 runs, vs the full `npm test` of about 15 min that was the only automated check at the end of Phase 2 |
| NFR3 | Switching an abstracted component's technology touches only its implementation file | One import site per library (AC5); every rule outside the adapters; Redis replaceable in `redis-fanout.js` alone; a Socket.IO swap touches `socketio.js` and `redis-fanout.js` (P3-D1 Tradeoff) |

| AC | Acceptance criterion | Test |
|---|---|---|
| AC1 | No library imported by a route handler | `tests/unit/architecture.test.js` (9 import mutation checks) |
| AC2 | Request ID, structured logging, error mapping visible in the lifecycle, not duplicated | `tests/unit/middleware.test.js`; the "not duplicated" source check in `architecture.test.js`; the unchanged Phase 1 observability test (access line keys) |
| AC3 | Unit tests without infrastructure, at least in-memory implementations and middleware | `tests/unit/` (77 tests): middleware, contracts on the in-memory implementations, document, auth and real-time handlers, metrics, WorkOS adapter, architecture, `public/` collision; anti-drift: the same contracts on real Postgres and on the real WorkOS adapter with the HTTP fake (`tests/stack/contracts.test.js`) |
| AC4 | All Phase 1 and Phase 2 tests pass without changes | The whole `npm test`; `tests/unit/prior-tests-unchanged.test.js` (prior files unchanged since `296990d`) |
| AC5 | A technology swap touches only its implementation file | `architecture.test.js`: each library in exactly one file; `fetch` only in the WorkOS adapter |

Quality-attribute ranking: Performance > Resilience > Scalability > Consistency > Maintainability.

## 2. What was decided (all approved by the Software Architect, 2026-11-17)
Full text in `architecture-decisions.md`, Phase 3 section.
- **P3-A Suite speed:** `test:unit` beside the Docker tests; NFR2 measured on it; the full `npm test` stays the proof of the ACs.
- **P3-B Repository conditions:** generic equality conditions built by the handler (`id`, `ownerId`, `version`) on `list`, `findOne`, `updateWhere`, `deleteWhere`; the PUT stays one atomic conditional write; 404 vs 409 by a second owner-conditioned read; socket `join` as two calls.
- **P3-C Request ID:** created once, `X-Request-Id` on every response (C15), on the request's other log lines; the access line unchanged.
- **P3-D1 What to abstract:** seams for storage, real-time, identity; `prom-client` and Redis consolidated into one file each; Express and `init-schema.js` not abstracted.
- **P3-D2 Seam shapes and core APIs:** three repositories in one `postgres.js`; `RealtimeGateway` with library-free handlers; three-method `IdentityProvider` with result values; a metrics module.
- **P3-D3 Cross-cutting:** the six-step pipeline; `AppError` plus five typed errors; unknown errors keep Phase 2's 503/500 paths; rate limiting, CORS, tracing and others deferred.
- **P3-D4 Test fixtures:** in-memory implementations by default, shared contract files run on both implementations, fault switch and fake clock, no mocking library.
- **P3-D5 Dependency injection:** explicit `createApp(deps)`; `server.js` as composition root with the startup and shutdown order.
- **P3-D6 Module layout:** layers as folders (`src/app.js`, `src/http`, `src/realtime`, `src/ports`, `src/adapters`); in-memory implementations in `tests/fakes/`.
- **Sub-phase choices P3-S1 to P3-S4** (all fields explained back and confirmed on 2026-11-17; no DRAFT field is left in Phase 3): S1 (3a) the inbound request-ID pattern, static files before the ops routes, the temporary metrics object, the request-bound logger; S2 (3b) the AC4 guard on prior files only, the empty-condition rule, PUT at the version limit, the shared test helper; S3 (3c) the interleaved edit-path measurement, `setupRedis` moved byte for byte, Socket.IO wiring tested in Docker; S4 (3d) the `cause` extension, `src/ids.js`, the adapter unit test with `fetchImpl`, `?provider=toString` kept.
- **Contract change:** C15 only (additive header). Everything else (C1-C14, document shape, status order, R1-R6, socket messages, metric names) unchanged.

## 3. Architecture (as built)
The approved as-built diagram is the **"Architecture diagram (cumulative)"** at the top of `architecture-decisions.md`. Outside the app nothing changed since Phase 2 except the `Dockerfile` (`COPY src ./src`). Inside each replica:

| Path | Layer | What |
|---|---|---|
| `server.js` | composition root | configuration once, `configError()` and exit 1 first, builds the adapters, `createApp(deps)`, `attach`, sweep timer, listen; SIGTERM: real-time, storage, exit |
| `src/app.js`, `src/http/middleware/`, `src/http/routes/`, `src/realtime/handlers.js` | web layer | pipeline, route handlers (ownership conditions, the auth flow), real-time rules; no library except Express in `src/app.js` |
| `src/errors.js`, `src/log.js`, `src/ids.js` | web layer, cross-cutting | typed errors; JSON logging with an optional request ID; `uuidPattern` |
| `src/ports/` | abstraction layer | `storage.js`, `realtime.js`, `identity.js` (JSDoc only) |
| `src/adapters/` | adapters | `postgres.js`, `socketio.js`, `redis-fanout.js`, `workos.js`, `prometheus.js`: the only library imports |
| `tests/fakes/`, `tests/contract/`, `tests/unit/` | test only | in-memory implementations and `test-app.js`; contract files; unit tests |

## 4. Status
Phase 3 is complete: 3a `b9f0f7f`, 3b `6c55864`, 3c `d6794c8`, 3d `b739d17`, 3e one commit made only when the architect says so. Branch `CollabDoc`, not pushed.

### Proven by an automated test
| Claim | Test | Last result and limits |
|---|---|---|
| AC1, AC5: libraries only in their adapter file, one site each; `fetch` only in `workos.js`; `server.js` imports no library | `unit/architecture.test.js` | Pass; 9 mutation checks. **Limit:** literal `require('name')` and literal `fetch(` only; a dynamic `import()`, a `require` with a variable name or an aliased `fetch` is not detected |
| AC2: request ID generated or reused (safe pattern), `X-Request-Id` on every answer, the ID on error lines and not on the access line; each error type to its Phase 2 status and body; the two unknown-error paths; status order | `unit/middleware.test.js`, `api/observability.test.js` (unchanged) | Pass; mutation checks in 3a |
| AC2 not duplicated: routes do not log, write error statuses or catch around awaited calls (one listed exception: `/healthz`) | `unit/architecture.test.js` | Pass; 4 mutation checks |
| AC3: contracts on the in-memory implementations; document, auth and real-time handlers; metrics text; WorkOS adapter | `unit/*.test.js` (77) | Pass, no infrastructure |
| AC3 anti-drift: the same contracts on real Postgres (23) and on the real WorkOS adapter with the HTTP fake WorkOS (6) | `stack/contracts.test.js` | Pass; a Postgres adapter that drops the `version` condition fails it |
| AC4: prior tests unchanged since `296990d` | `unit/prior-tests-unchanged.test.js` | Pass; editing, deleting or renaming a prior test fails it; added files allowed. **Limits:** needs git with `296990d` in the history; tracked files only; added files and the runner (`tests/run.js`, `package.json` scripts) are not checked, review only |
| AC4: all Phase 1 and Phase 2 tests pass | the whole `npm test` | Pass (see `phase3-handoff.md` for the last run) |
| C3: another user's document is 404 (never 409) on GET, PUT, DELETE | `unit/handlers-docs.test.js`, `api/ownership.test.js` (unchanged) | Pass |
| PUT at version 2147483647 answers as in Phase 2 | `unit/handlers-docs.test.js` | Pass; 2 mutation checks |
| Real-time: handshake order, join acks, edit validation and relay, sweep | `unit/realtime-handlers.test.js`; Docker real-time tests (unchanged) | Pass; 15 unit and 3 Docker mutation checks |
| Callback outcome order, NFR1 login metric without the WorkOS wait (P2-E2), both WorkOS log lines with the request ID | `unit/handlers-auth.test.js`; `load/load.test.js` (unchanged) | Pass; mutation checks in 3d |
| Our metric families byte-identical to Phase 2 | `unit/metrics.test.js` | Pass; 4 mutation checks |
| `public/` holds nothing at a route path | `unit/public-collision.test.js` | Pass; 3 mutation checks |
| NFR2: unit suite in seconds | `tests/run.js` prints the time, fails above 30 s | Median 569 ms (10 runs). The full `npm test` took 1194 s (19.9 min) in 3e, at P3-A's revisit threshold of about 20 min |

### Measured or checked by hand (not part of `npm test`)
- Edit-to-peer p95 before and after 3c, interleaved, 10 runs each: crossPeer median 6.8 ms before and after; nginxPeer 6.0 ms vs 6.45 ms (noise). `phase3-plan.md` section 6.
- Byte-for-byte moves checked with word diffs: `setupRedis` (3c), `createMetrics` (3d). `phase3-handoff.md`.
- The fresh reviewers' old-vs-new comparisons, notably 37 callback, login and logout scenarios identical in 3d.

### Assumed (not proven by a test)
- The in-memory implementations behave like the real adapters beyond the contract cases (P3-D4 Tradeoff: timestamp precision, real concurrency, ordering of ties).
- The Socket.IO wiring is right beyond what the Docker tests exercise (no adapter-level unit test, P3-S3).
- The import scan sees every import (its limit above).
- Carried from Phase 2: NFR4 (10x) from sizing math only; the SLA figures are the worksheet's model; the fake WorkOS matches the real API between opt-in runs; Linux only.

## 5. Known shortcuts and gaps
- **The inbound `X-Request-Id` is not trustworthy:** nginx passes the client's header through, so a client can choose the ID that appears in our logs (P3-C As built, P3-S1).
- **Static files before the ops routes:** a future file or folder in `public/` at a route path would shadow it; `public-collision.test.js` guards it (P3-D3, P3-S1).
- **`?provider=toString`** (and other built-in object keys) is accepted on `GET /api/auth/login`, as in Phase 2; WorkOS gets a meaningless provider value. Candidate for Phase 5 input validation (P3-S4).
- **The ownership rule is written in five places** (list, GET, PUT, DELETE, socket `join`) and the handlers know storage field names and the version arithmetic, including the version-limit special case (P3-B Tradeoff, P3-S2).
- **Unknown errors inside handlers look like storage outages** (503, `kind=storage`), as in Phase 2 (P3-D3 Tradeoff).
- **No request ID on socket events, no tracing, no request ID from nginx** (P3-D3 deferred).
- **The full `npm test` is at P3-A's revisit threshold:** 1194 s (19.9 min) in 3e, against about 15 min at the end of Phase 2. Architect's decision: a note only for now; **at the next full run (start of Phase 4), measure the time per group** so the trigger rests on data.
- **The AC4 guard's limits:** it needs the git history; it checks tracked prior files only, not added files and not the runner (`tests/run.js`, the `package.json` scripts), so a runner change that skips a prior group is caught only by review; the clean-checkout test does not run `test:unit`.
- Carried from Phase 2: no TLS (go-live requirement); our own Google OAuth client before go-live; open risk P2-E8 (WorkOS-side deletions reach our sessions only through the README runbook); no notification channel; one host; `scripts/workos-hash.js` and the historical staging check kept until the architect decides; the test stacks' Prometheus DNS search domain (P2-S11).

## 6. What Phase 4 must keep stable
- **Everything Phase 3 kept stable** (phase2-summary.md section 6): the document shape, routes and contracts C1-C14, the version/409 mechanism, the auth status order, the identity model, R1-R6 and the socket messages, metric names, the fake WorkOS as the identity test double.
- **C15:** `X-Request-Id` on every HTTP response.
- **The layering:** libraries only in `src/adapters/` (one file each); `server.js` as the only composition root; `createApp(deps)` as the way to build the app. A new layer (Phase 4's domain layer) gets its own folder and, likely, a second import rule (P3-D6 Revisit when).
- **The interfaces** in `src/ports/` and their contract files: any change to an interface changes its contract file, both implementations, and is approved (P3-D2).
- **The tests:** every AC test keeps its meaning; prior tests unchanged unless approved (the AC4 guard's baseline is `296990d`; a planned change to a Phase 3 test is reviewed, not guarded).

## 7. How to run the tests
Prerequisites: Linux, Docker with Compose v2, Node 22, network access for image pulls. No `.env` is needed for `npm test`.

```bash
npm ci
```
Fast, no infrastructure (about 1 s):
```bash
npm run test:unit
```
Everything (unit first, then docs, the isolated stack with the fake WorkOS, api, load, stack; about 15 min):
```bash
npm test
```
To test uncommitted changes (the deploy and clean-checkout tests otherwise clone the committed state):
```bash
DEPLOY_SOURCE=worktree npm test
```
Opt-in, against a real WorkOS staging environment (reads `WORKOS_API_KEY` and `WORKOS_CLIENT_ID` from `.env`):
```bash
npm run test:workos
```
