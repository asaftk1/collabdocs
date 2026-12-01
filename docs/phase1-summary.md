# Phase 1 summary (input for Phase 2)

Sources of truth: `phase1-decisions.md`, `phase1-spec.md`; orientation and sub-phase history in `phase1-handoff.md`. This file keeps "proven" and "assumed" apart.

## 1. What was decided (approved by the Software Architect)
- **Topology (D1):** Docker Compose on one host: two stateless Node replicas (`app1`, `app2`) behind nginx.
- **Storage (D2, D3):** PostgreSQL, no cache, named volume `pgdata`. No Phase 0 data was migrated. Host-loss recovery is a manual `pg_dump` restore, and only works if dumps were copied off the host.
- **Concurrency (D2b, 5A):** optimistic, `version` column required on PUT. A stale version returns 409 `{ error, currentVersion }`; a missing or invalid version returns 400. Detection only, no merge.
- **Reproducibility (D4):** Compose, Dockerfile and a README deploy block. Linux only.
- **Observability (D5, 3C):** JSON request logs to stdout, `/healthz`, per-replica `/metrics`, reached through nginx paths `/_replica/app1|app2/...`.
- **Failure handling (2B):** nginx passive failure detection plus Docker healthchecks (visibility and start order). POST is not retried; PUT and GET are.
- **Backups (4C, 9, 1e A1/B1/C1):** hourly `pg_dump` (24 hourly + 7 daily) by a `backup` service into a bind-mounted `BACKUP_DIR`; `backup.sh --check` drives its healthcheck; restore with `pg_restore --clean --if-exists --no-owner`. Copying off the host is manual.
- **Frontend (1B, 1d):** on 409 autosave stops, the text stays, a banner offers copy or reload; drafts are kept in `localStorage` until a 200.
- **Test tooling (7A, 8C):** `node:test`, no test dependencies; a one-shot `schema` service applies numbered SQL migrations.
- **Load test (1f-2, approved):** one Node process, built-in `http`, open-loop schedule, no dependencies; half the VUs through each `/_replica/appN` path.

## 2. Proven by an automated test
| Claim | Test | Scope and limits |
|---|---|---|
| Deploy from the README block works (AC1) | `stack/deploy.test.js` | Warm image cache only. |
| State survives `down`/`up` and a recreated db container (AC2) | `stack/persistence.test.js` | |
| Concurrent writes: exactly one 200 and one 409 per round, stored content equals the winner (AC3) | `api/concurrency.test.js` | 50 rounds, one PUT per replica path. |
| `/healthz` is 200, and 503 within 3 s of losing the database (AC4) | `stack/health.test.js`, `api/observability.test.js` | Measured 503 at about 2.0 s, a small margin. |
| The suite runs from a clean checkout (AC6) | `stack/clean-checkout.test.js` | Committed state only; runs the API tests, not the stack tests. |
| The full suite passes by default | `npm test` (default clone mode) on the working tree with the load test wired in | api 38/38, load 2/2, stack 14/14, exit 0, 8 m 21 s. Clone mode clones the committed state (`e8fbb99`) for the deploy and clean-checkout tests only; the load test and the other tests ran on the working tree. Earlier run on `e8fbb99` alone: api 38/38, stack 14/14, 326 s. |
| Backup, retention, `--check` and restore | `stack/backup.test.js` | Direct calls to `backup.sh`, not an hour of running. |
| UI conflict and draft logic | `api/ui-contract.test.js` | Fake DOM, not a real browser. |
| **AC5 at 100 writes/s** | `tests/load/load.test.js` | See section 3. Each assertion was mutation-checked and fails as expected (write p95, read p95, ratio, failed requests, 5xx). |

## 3. Load test results (AC5): single run, one machine
All of this ran on **one machine with the load generator on the same host as the stack**, so the figures are conservative and are **not a production figure**. VUs went through `/_replica/app1` and `/_replica/app2` (half each): **nginx balancing was bypassed, so load balancing across replicas is not tested by this run.** Each target: 60 s measured, 5 s warm-up excluded, one 20 KB document per VU, one PUT per second and one GET every 5 s. Client timer lag p95 was 0.5-0.6 ms, under the 5 ms limit, so the client timing is trustworthy.

| | 100 writes/s | 400 writes/s |
|---|---|---|
| Enforced by the test? | **Yes** (thresholds below) | **No. Report-only**; asserts only "no failed requests" |
| Achieved write rate | 100/s | 400/s |
| Write p95 (threshold < 200 ms) | 6.6 ms | 5.2 ms |
| Read p95 (threshold < 200 ms) | 5.9 ms | 4.1 ms |
| Write p95 first 10 s / last 10 s (threshold: last < 2 x first) | 7.1 / 6.3 ms | 5.0 / 5.5 ms |
| Failed requests, 5xx, timeouts, non-2xx | 0 | 0 |
| 409 responses (expected 0, each VU owns its document; not evidence about conflict behavior, that is AC3) | 0 | 0 |
| Per replica: client p95 over last 1000 requests vs `/metrics` p95 (difference) | app1 6.3 vs 3.9 (+2.4); app2 6.2 vs 3.9 (+2.3) | app1 8.5 vs 4.1 (+4.4); app2 7.1 vs 3.6 (+3.5) |

At 400 writes/s the figures are well under the 200 ms thresholds, but the test does not enforce them; that run shows the numbers, and the 400 target is **not enforced by the test**. Mid-run CPU at 400/s: app1 71%, app2 75%, db 33%, nginx 34% (one `docker stats` sample at the midpoint, which itself adds a little load). The replicas were the busiest component, but nothing was saturated and no target was missed, so no bottleneck is claimed.

The table is one named run (`npm run test:load`). The later full `npm test` run gave close figures (write p95 6.7 ms at 100 writes/s, 4.2 ms at 400 writes/s); the two runs are not mixed in the table.

The `/metrics` p95 is lower than the client p95 by 2-4 ms. That is the expected direction: the server measures from request arrival to response finish, and the client also includes nginx, the network stack and its own event loop. This is a consistency check, not a check against injected known latencies.

## 4. Assumed (not proven by a test)
- **NFR4, 10x headroom: not demonstrated by this run.** It is argued from the sizing math (`phase1-decisions.md` 0.3) only. The run used an empty database, one document per VU, no conflicts, and bypassed nginx balancing; app CPU was already 71-75% at 400 writes/s (one sample), so 10x (4,000 writes/s) is not shown to fit on these two replicas. The 400 writes/s run is also not enforced by the test.
- **Sizing inputs:** 1,000 concurrent users at MVP, 0.2 writes/s per user, 2x peak, 20 KB documents.
- **NFR5 (10 min deploy) on a cold image cache:** measured once per mode by hand in a nested Docker daemon (198 s and 279 s); not an automated test and not a precise figure.
- **Host loss recovery:** a manual restore from dumps copied off the host; the steps were followed once by hand on a simulated new host.
- **Replica recovery (NFR3):** the second replica keeps serving; a hung or manually stopped replica needs an operator.
- **Real browser behavior:** layout, the leave-page dialog and the clipboard were checked manually only.

## 5. Open known gaps
- The original 502 on a PUT through nginx while a replica was stopped was never reproduced; cause unconfirmed.
- After a restart-policy restart, replica addresses can swap and `/_replica/appN` can misroute (nginx resolves DNS only at start). Workaround: `docker compose restart nginx`.
- macOS and Windows/WSL are untested.
- The README fixes (a-d) were verified on this machine only.
- Storage-loss detection margin is small (about 2.0 s against 3 s).
- The `/metrics` p95 was compared to the client's p95 but NOT checked against injected known latencies.
- The `X-Probe` header lets any client hide a request from the log and metrics.
- Documents above about 64 KB (browser keepalive) or 100 KB (Express JSON limit) were not tested; the sizing assumption is 20 KB.
- The first POST to a hung replica returns 504 after 5 s.
- The hourly backup loop was never observed running for an hour, and the healthy-to-unhealthy transition of the live `backup` service was not watched.
- No alerting beyond Docker health status.
- The load test covers one run per target, one document size, and has no mixed-conflict or restart-under-load scenario.
- Phase 2 must not start until Phase 1 is approved.
