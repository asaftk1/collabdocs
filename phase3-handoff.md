# Phase 3 handoff (sub-phase history, verification, working notes)

Decisions: `architecture-decisions.md` (Phase 3 section). Summary for Phase 4: `phase3-summary.md`. Plan: `phase3-plan.md` (section 6: approvals and notes collected during 3a-3d).

Every sub-phase followed the same loop (`phase3-plan.md` section 5): the exact file list approved first; implement; `npm run test:unit`; mutation checks for each risky rule (break the code, see a test fail, restore, check the file is byte-identical); a fresh reviewer agent checks the diff against the behavior checklist without seeing the implementer's reasoning; fix; the full `DEPLOY_SOURCE=worktree npm test`; a report that starts with "Decisions that need your approval"; commit on the architect's word; then the clean-checkout and clone-mode deploy tests against the new commit. Nothing was pushed.

## 3a Pipeline and composition root (`b9f0f7f`)
- **Built:** `src/app.js` (`createApp(deps)`, the six-step pipeline), `src/errors.js`, `src/log.js`, `src/http/middleware/` (request context, access log, session, JSON-only, error mapper), `src/http/routes/` (docs, auth, ops); `server.js` as composition root; `npm run test:unit` run first by `tests/run.js` (30 s limit); `Dockerfile` `COPY src`. Temporary: the raw pool and Socket.IO server in `deps`, `prom-client` in `server.js`.
- **Approved in the report:** the inbound request-ID pattern `^[A-Za-z0-9._-]{1,128}$`; static files before the ops routes (the approved P3-D3 order kept literally). Recorded as P3-S1.
- **Reviewer:** no behavior change; startup and SIGTERM order PASS. Nits fixed: an empty rejection logs as in Phase 2; a synchronous driver throw in the session check is a 503; a unit run killed by a signal fails the runner.
- **Mutation checks:** request-context removed, `requestId` added to the access line, `NotFoundError` mapped to 400, unknown route errors as 500, PUT 409 without the second read, a prior test edited: all caught.
- **Flake (first full run):** two api tests timed out waiting 5 s for a spawned `server.js` (`crud.test.js` "a database failure returns 503 and the app still starts", `observability.test.js` "/healthz returns 503 within about a second ...") and the client test `ui-realtime.test.js` "review 2" failed. Not reproduced: startup measured about 230 ms for both the new and the Phase 2 `server.js`; the api group passed 89/89 twice on a fresh stack; the second full run passed every group. Standing rule from then on: report it at once if it reappears. **It did not reappear in 3b-3e.**
- **Clone checks after the commit:** clean-checkout pass (api 89/89 in the clone), clone-mode deploy pass (15 s).

## 3b Storage (`6c55864`)
- **Built:** `src/ports/storage.js`; `src/adapters/postgres.js` (the only `pg` import; driver errors to `StorageUnavailableError`); `tests/fakes/memory-storage.js` (fault switch, fake clock, Postgres constraints copied); contract files (`tests/contract/*.contract.js`) on the in-memory implementation (`tests/unit/contracts.test.js`) and on real Postgres inside the app image (`tests/stack/contracts.test.js`, `tests/contract/postgres.run.js`); `tests/unit/handlers-docs.test.js`; `tests/fakes/test-app.js`. Every handler and the socket code moved to the repositories.
- **Approved:** AC4 guard option (a), `--diff-filter=DMRT` (editing, deleting, renaming a prior test, also a staged `git mv`, and editing a prior helper each fail it; an added file passes); an empty condition throws; `tests/fakes/test-app.js`; PUT at version 2147483647 restored exactly (option a). Recorded as P3-S2.
- **Found by a unit test, confirmed by the reviewer and the Postgres contract run:** the PUT version-limit behavior change (503 instead of 404/409, because Postgres rejects 2147483648 even when no row matches). Fixed as approved; unit test with two mutation checks.
- **Reviewer:** C3 (404, never 409) PASS; socket `join` with two calls PASS; startup and SIGTERM PASS. Fixed: the in-memory implementation now matches upper-case UUIDs like Postgres (contract case added; Postgres contract 23/23).
- **Mutation checks:** 8 unit (in-memory `updateWhere` ignoring `version`, PUT 409 without the second read, GET/DELETE/list without the owner condition, empty condition allowed, expiry with `>=`, email conflict ignored) and 1 Docker (the Postgres adapter dropping the `version` condition fails the conditional-write and race cases).
- **Machine freeze:** the first full run was interrupted by a machine freeze and treated as invalid. Leftovers of the `collabdocs-test` stack only (11 containers, its network, `collabdocs-test_pgdata`, `collabdocs-test_prometheus-data`, the backup temp folder) were removed; the dev stack's volumes (`collabdocs_pgdata`, `collabdocs_prometheus-data`), other projects and unlabeled volumes were not touched. The rerun passed every group.
- **Clone checks after the commit:** both pass (api 89/89 in the clone; deploy 14 s).

## 3c Real-time (`d6794c8`)
- **Built:** `src/ports/realtime.js`; `src/realtime/handlers.js` (handshake, join, edit, sweep; no library); `src/adapters/socketio.js` (the only `socket.io` import); `src/adapters/redis-fanout.js` (the only `redis` and `@socket.io/redis-adapter` imports); `tests/fakes/memory-realtime.js`; `tests/unit/realtime-handlers.test.js`.
- **`setupRedis` word diff** (`6c55864` `server.js` vs `redis-fanout.js`; `[-removed-]`, `{+added+}`; the ~55 lines between the hunks identical):
  ```
  {+function setupRedis(url, { log, metrics }) {+}
    let lastRedisLog = 0;[-function setupRedis(url) {-]
    ...
  [-io.adapter(createAdapter(pub, sub));-]  return { pub, [-sub-]{+sub, adapter: createAdapter(pub, sub)+} };
  ```
- **Edit-to-peer p95** (recorded in `phase3-plan.md` section 6): two blocks measured 20 minutes apart differed by 1-2 ms; two interleaved rounds (before, after, before, after; 5 runs each on one freshly built stack) gave the same median, crossPeer 6.8 ms before and after, nginxPeer 6.0 ms vs 6.45 ms. Recorded as P3-S3.
- **Mutation checks:** 15 unit (each handshake, join, edit and sweep rule) and 3 Docker on the Socket.IO wiring (edit relayed to the sender too: 1 test fails; rejection without `data.code`: 2; ack before joining the room: 6).
- **Reviewer:** PASS on `setupRedis` byte for byte (creating the clients earlier is not observable: `createAdapter` returns a factory), acks, handshake order, sweep, edit without storage, `saved` not awaited, startup and SIGTERM, the gauge. Nit acted on in 3d: `uuidPattern` imported from an HTTP route file.
- **Clone checks after the commit:** both pass (api 89/89; deploy 15 s).

## 3d Identity and metrics (`b739d17`)
- **Built:** `src/ports/identity.js`; `src/adapters/workos.js` (the only `fetch`; URLs, provider names, 3 s timeout, `sid` claim, `workos_request_duration_seconds`; no log, no request); `src/adapters/prometheus.js` (the only `prom-client` import); `src/ids.js`; `tests/fakes/memory-identity.js`; `tests/contract/identity.contract.js` on the in-memory provider and, in Docker, on the real adapter with the HTTP fake WorkOS (`tests/contract/workos.run.js`); `tests/unit/handlers-auth.test.js`, `metrics.test.js`, `workos-adapter.test.js`.
- **Approved:** the `cause` field on `exchangeCode`'s `unavailable` failure (extension of P3-D2); `src/ids.js`; `tests/unit/workos-adapter.test.js` and the optional `fetchImpl`. Recorded as P3-S4, with the `?provider=toString` note.
- **`createMetrics` word diff** (`d6794c8` `server.js` vs `prometheus.js`): only `function [-createMetrics()-]{+createMetrics({ authProvider })+} {`. The rendered text of our eight metric families is byte-identical, fresh (38 lines) and after the same calls (77 lines); `tests/unit/metrics.test.js` pins it.
- **Mutation checks:** P2-E2 (the handler drops the wait; the access log drops the subtraction; the wait counted twice), callback order (provider before the storage check; state before `cancelled`; the email rule after the user mapping, first undetected because the redirect was the same, then caught by checking that no account is created; `invalid_code` as `unavailable`), metrics (a bucket, a lost family, a renamed label, a lost zero-initialized series), the adapter (writes a log line; adds the wait to `res.locals`; the timeout signal removed).
- **Reviewer:** PASS on all six items, with its own old-vs-new harness: 37 callback, login and logout scenarios identical (status, Location, every Set-Cookie, body, every log line, every metrics call); the captured WorkOS request byte-identical; with a 1.5 s WorkOS wait the login metric about 1.6-1.9 ms in both versions. Fixed: two test gaps (timeout signal; a real-wait NFR1 test that catches a double count).
- **Docker:** identity contract on the real adapter and the HTTP fake WorkOS 6/6; Postgres contract 23/23.
- **Clone checks after the commit:** both pass (api 89/89; deploy 15 s).

## 3e Verification and documentation (this commit)
- **Built:** `tests/unit/architecture.test.js` (AC1, AC5, AC2 "not duplicated"; 9 import and 4 route-rule mutation checks; its limit: literal `require('name')` and `fetch(` only, so a dynamic `import()`, a `require` with a variable name or an aliased `fetch` is not detected); `tests/unit/public-collision.test.js` (3 mutation checks: `public/healthz`, `public/metrics/`, `public/api/docs/`).
- **NFR2:** 10 runs of `npm run test:unit` (77 tests): 536, 547, 554, 555, 565, 572, 576, 581, 594, 614 ms; median 569 ms.
- **As-built diagram:** checked against the code and rendered with Mermaid 10.9.1 (29 nodes, 37 edges); approved by the architect on 2026-11-17; it replaces the Phase 2 as-built diagram at the top of `architecture-decisions.md`.
- **Documentation:** `architecture-decisions.md` (as-built diagram, status, C15, As built notes on P3-A to P3-D6, P3-S1 to P3-S4, every field explained back and confirmed by the architect, summary table); `phase3-summary.md`; this file; README "Tests"; `phase3-plan.md` marked done.
- **Full `DEPLOY_SOURCE=worktree npm test` (3e):** all groups pass (unit 77/77 in 0.5 s, docs 2/2, api 89/89, load 3/3, stack 30/30 with the Postgres contract 23/23 and the fake-WorkOS contract 6/6); **1194 s (19.9 min) wall clock**, against about 15 min at the end of Phase 2. This is at the P3-A revisit threshold ("past about 20 min"); see P3-A.

## Full-run results per sub-phase (`DEPLOY_SOURCE=worktree npm test`)
| Sub-phase | unit | docs | api | load | stack | Notes |
|---|---|---|---|---|---|---|
| 3a (second run) | 8/8 | 2/2 | 89/89 | 3/3 | 28/28 | first run: the startup-timeout flake (above) |
| 3b (after the freeze) | 41/41 | 2/2 | 89/89 | 3/3 | 29/29 | Postgres contract 23/23 |
| 3c | 50/50 | 2/2 | 89/89 | 3/3 | 29/29 | crossPeer p95 6.4 ms |
| 3d | 72/72 | 2/2 | 89/89 | 3/3 | 30/30 | fake-WorkOS contract 6/6; NFR1 callback p95 20.3 ms |
| 3e | 77/77 | 2/2 | 89/89 | 3/3 | 30/30 | 1194 s in total; crossPeer p95 5.9 ms; `HighErrorRate` after 97 s |

## Working notes
- **Test stacks only:** every Docker run used the isolated `collabdocs-test` project (port 3180) or the load stack; the dev stack was never used by a test. After an interrupted run, check with `docker ps -a --filter label=com.docker.compose.project=collabdocs-test` and remove that project only (`tests/helpers/compose.js` `compose(['down', '-v', '--remove-orphans'])`).
- **Clone-mode checks:** the clean-checkout and deploy tests clone the committed state, so they prove a sub-phase only after its commit; they were run again after every commit.
- **Measuring the edit path:** bring up one stack and run `tests/api/realtime.test.js` several times; compare before/after only with interleaved rounds (a separate worktree of the old commit, with `node_modules` linked, for the "before" image).
- **Scratch tools** used in this phase (not in the repository): runners for single stack or api files, the p95 runner, the metrics comparison script, and the reviewers' old-vs-new harnesses.
- **Memory note:** the temporary 3e to-do note in the assistant's memory is replaced by `phase3-plan.md` section 6 and this file.
