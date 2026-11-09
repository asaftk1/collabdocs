# Phase 1 handoff (CollabDocs)

Source of truth: `phase1-decisions.md` (decision log) and `phase1-spec.md` (spec). This file is a short status and orientation note; if it disagrees with them, they win. Rules of work: `HowToWork.md`.

## 1. Decisions (one line each; all approved by the Software Architect)
- **D1** Docker Compose on one host, two stateless Node replicas (`app1`, `app2`) behind nginx.
- **D2** PostgreSQL, no cache. Phase 0 data is not migrated.
- **D2b** Optimistic concurrency: `version` column, required on PUT, 409 returns only `currentVersion`, detection only (no merge).
- **D3** Postgres on named volume `pgdata`; host-loss recovery is a manual `pg_dump` restore, only if dumps were copied off the host.
- **D4** Reproducibility via Compose + Dockerfile + README deploy block.
- **D5** JSON request logs to stdout, `/healthz`, `/metrics` per replica.
- **1B** On 409: autosave stops, text stays, banner with "Copy my text" / "Reload (discard mine)"; draft kept in `localStorage` until a 200.
- **2B** nginx passive failure detection only, plus Docker healthchecks for visibility and start order.
- **3C** Per-replica metrics via two named services and nginx paths `/_replica/app1|app2/...`; no new component.
- **4C** Hourly `pg_dump`, keep 24 hourly + 7 daily, `backup` Compose service, bind-mounted `BACKUP_DIR`; copying off host is manual.
- **5A** 409 body `{ "error": "Version conflict", "currentVersion": n }`; missing/invalid `version` is 400.
- **Item 6** Migration removed. There is no real Phase 0 data; the system starts with an empty database.
- **7A** Node built-in `node:test`, no test dependencies. **8C** one-shot `schema` service applies numbered SQL migrations under an advisory lock.
- nginx POST retry stays OFF (PUT/GET are retried). `init: true` on app services. nginx `depends_on ... restart: true` on app1/app2.
- NFR3 is read as service recovery (the second replica keeps serving). A manually stopped or hung replica is not restarted (needs an operator); a crashed process is restarted by Docker.
- **9** `backup.sh --check` as a script mode: the `backup` healthcheck runs `scripts/backup.sh --check` (healthy = newest hourly dump younger than 2 x `BACKUP_INTERVAL_SECONDS`; Docker only reports it). Testability of the stale-dump case outweighs the extra mode and the file-naming coupling. Cost: the dump file naming (`collabdocs-*.dump`) is relied on in two places (dump/prune code and `--check`), so a rename must update both.
- **1e choices A1, B1, C1.** A1: the `backup` container runs as `BACKUP_UID:BACKUP_GID` (1000 is only a default; the README deploy block appends the values from `id -u` / `id -g` and runs `mkdir -p backups`). B1: a failed dump is logged and retried at the next interval, and the healthcheck reports staleness (detection only, no restart). C1: restore with `pg_restore --clean --if-exists --no-owner` into the database the `schema` service prepared.
- 1d decisions: per-tab draft keys `collabdocs:draft:<id>:<tabId>`; Restore starts an ordinary autosave about 1 s later using the current version; only the newest leftover draft is offered (Restore removes the document's other drafts, Discard removes all of them).

## 2. Status per sub-phase
1a, 1b and 1c were committed together in `ede88c1`.
- **1a Data/API** (in `ede88c1`): Postgres storage, versioned PUT, 409/400/503 behavior, `crud` and `concurrency` api tests. Approved. Not verified: see 1b.
- **1b Platform** (in `ede88c1`): Compose stack, nginx, schema service, Dockerfile, failover/persistence/deploy stack tests, test wrapper. Approved. Not verified: original 502 (section 4), restart-policy address swap, real-clone and cold-cache deploy.
- **1c Observability** (`ede88c1`, message "Phase 1c: platform, observability, optimistic concurrency"): `/healthz` (1 s timeout), `/metrics`, JSON logs, `X-Probe` mute. Approved. Not verified: p95 against known latencies.
- **1d Frontend** (`070da1f`, "Phase 1d: frontend conflict handling and draft backup"): `public/doc.html` rewrite, `tests/helpers/editor.js`, `tests/api/ui-contract.test.js` (16 tests, mutation-checked). **The architect's manual browser checklist passed.** Not verified: large documents (keepalive/JSON limits).
- **1e Operations** (`90a7068`, "Phase 1e: backup service, --check mode, restore docs"): `backup` Compose service, `scripts/backup.sh` (`--once`, `--check`), README Backups and restore sections, `stack/backup.test.js` (4 tests: retention with seeded files plus a real dump, `--check`, real service dump restored into a scratch DB with matching rows, failure with the database stopped). Approved. Also checked by hand: a non-1000 `BACKUP_UID`, a root-owned `BACKUP_DIR` and its `chown` fix, and the README restore steps on a simulated new host (this found and fixed README restore step 1: `up --wait db schema` returns exit 1 because `schema` exits, so it is now `up -d --wait db` then `run --rm schema`).
- **1f Verification is split:** **1f-1** (AC1 and AC6: deployment proof) first, then **1f-2** (AC5 load test plus the Phase 1 summary).
- **1f-1 Deployment proof** (built and run, **not yet committed**; approved to commit only when the architect says so):
  - `npm test` on a fresh clone of the committed state `90a7068` (`npm ci`, then `npm test`): exit 0, api 38/38, stack 13/13, 304 s.
  - README deploy block run by hand on a real `git clone` (warm image cache): `up --wait` 15.3 s, `/healthz` 200 on both replicas, create and PUT through nginx worked.
  - **Cold-cache deploy, measured by hand: one measurement per mode, not a precise figure.** Both ran on this machine's network, inside a nested Docker daemon (`docker:dind`, privileged, 0 images and an empty build cache), against a real `git clone`, with the `docker:dind` image pull (112 s) excluded. Network speed inside the nested daemon may differ from the host. Run A, the README block as written: 198 s clone to healthy, `/healthz` 200 on both replicas at 195 s (pulls and build overlapped, so they cannot be separated). Run B, the same steps with pull, build and up as separate commands: 279 s total, of which pull (postgres + nginx) 166 s, app image build (includes the `node:22-alpine` pull and `npm ci`) 96 s, `up --wait` 16 s. Both are under NFR5 (600 s). Timer resolution was 1 s. The AC1 test in the suite (`stack/deploy.test.js`) is still warm-cache only; the cold-cache evidence is manual.
  - **AC6:** `tests/stack/clean-checkout.test.js` built: clones the committed repo, checks there is no `node_modules`, runs `npm ci`, starts its own stack (project `collabdocs-clean`, port 3200, temp `BACKUP_DIR`), runs `npm run test:api` there (38/38) and cleans up (23 s). It was mutation-checked (pointing the API tests at a dead port made it fail), but the failure message of that mutant run was not verified. A first run failed because an inherited `NODE_TEST_CONTEXT` silenced the nested `node --test`; the test now deletes that variable.
  - **README findings, fixed in the working tree (a-d):** (a) the project name (directory name) and port 3000 collide with another stack on the same machine: documented, `COMPOSE_PROJECT_NAME` / `HTTP_PORT` in `.env`; (b) the placeholder password: `.env.example` now leaves `POSTGRES_PASSWORD` empty and Compose refuses to start until it is set; (c) `<REPO_URL>` and `<BRANCH>` are now explicit placeholders; (d) Linux-only is stated as a limitation. `deploy.test.js` now injects a password after `cp` and substitutes both placeholders.
  - **Test counts at the last full run (working tree with the 1f-1 changes, `DEPLOY_SOURCE=worktree`):** api 38/38, stack 14/14, exit 0, 326 s. `deploy.test.js` (worktree) 15 s.

## 3. Acceptance criteria 1-6
| AC | State | Evidence |
|---|---|---|
| 1 Deploy from docs < 10 min | **partial** | `stack/deploy.test.js` passes (warm image cache; the default `clone` mode passed on the committed `90a7068`, worktree mode on the 1f-1 changes). Cold cache: one manual measurement per mode inside a nested Docker daemon (A 198 s as written, B 279 s serial), on this machine's network; not an automated test and not a precise figure. |
| 2 State survives recreation | done | `stack/persistence.test.js` passes (db-recreate case run repeatedly). |
| 3 Concurrent saves | done | `api/concurrency.test.js` (50 rounds, one PUT per replica path) passes. |
| 4 Health + storage-loss detection | done | `stack/health.test.js` and `api/observability.test.js` pass (503 about 2.0 s against a 3 s limit). |
| 5 Load test | **built, passing, not committed** | `tests/load/load.test.js`: 100 writes/s asserted (passes); 400 writes/s report-only (not enforced). Same-machine generator, bypasses nginx balancing. See `phase1-summary.md`. |
| 6 Suite runs from clean checkout | **built, passing, not committed** | `stack/clean-checkout.test.js` passes (23 s, 38/38 in the clone). Mutation-checked; the mutant's failure message was not verified. It tests the committed state only and runs the API tests, not the stack tests. |

## 4. Known gaps and unverified items
- The original 502 on a PUT through nginx while a replica was stopped (1b failover test 3) was never reproduced; cause unconfirmed. PUT retry was verified to work.
- After a restart-policy restart, replica addresses can swap and `/_replica/appN` can misroute (nginx resolves DNS only at start). Workaround: `docker compose restart nginx`. Documented, not fixed.
- NFR5 (10 min deploy) on a cold image cache: measured once per mode by hand (A 198 s, B 279 s) inside a nested Docker daemon on this machine's network; not an automated test, network-dependent, not a precise figure.
- macOS and Windows/WSL are untested; the README states Linux only (`id -u` / `id -g` and bind-mount ownership assume Linux).
- The README fixes (a-d) and the deploy test changes were verified by the working-tree runs above, not on a second clean machine. The (b) refusal was observed on a whole-block paste: the README deploy block (with the two placeholders replaced, in a clean shell with no `POSTGRES_PASSWORD` set, on a clone of a scratch copy that held the new files) ran every line up to the last, where `docker compose up -d --build --wait` stopped with exit 1 and six lines of the form `error while interpolating services.app1.environment.DATABASE_URL: required variable POSTGRES_PASSWORD is missing a value: set POSTGRES_PASSWORD in .env` (for app1, app2, backup, db, schema and x-app); no container, volume or network was created. After setting the password in `.env`, running only the last line returned 0 in 16 s with all services healthy and `/healthz` 200 on both replicas. One run, on this machine.
- Storage-loss detection margin is small: about 2.0 s against the 3 s limit.
- The `/metrics` p95 was compared to the client's p95 in the load test (server value 2.3-4.4 ms lower, in the expected direction), but it was NOT checked against injected known latencies.
- The `X-Probe` header lets any client hide a request from the log and metrics.
- Browsers limit keepalive requests to about 64 KB and Express's JSON limit is 100 KB; the sizing assumption was 20 KB documents. Larger documents were not tested.
- NFR4 (10x headroom) is argued from the log's math, not asserted by a test.
- The first POST to a hung replica returns 504 after the 5 s timeout (POST is deliberately not retried).
- UI logic is tested in a fake DOM; real layout, leave dialog, clipboard were checked manually only.
- The hourly backup loop was never observed running for an hour (retention and dumps are tested by calling `backup.sh --once` directly and by the startup dump).
- The healthy-to-unhealthy transition of the live `backup` service was not observed. The stale-dump case is tested through `--check`, and a service that could not write was seen `unhealthy`, but a running healthy service going stale was not watched.
- No alerting beyond Docker health status: a failed or stale backup is visible only in `docker compose ps` and the logs.

## 5. What remains
- **1f-1:** committed as `e8fbb99`. The full `npm test` in default clone mode on `e8fbb99` passed: api 38/38, stack 14/14, exit 0, 326 s.
- **1f-2:** built and run, **not committed**: `tests/load/load.test.js` (AC5, `npm run test:load`) and `phase1-summary.md`. Results are in the summary and in the 1f-2 report. The load test is self-contained (own stack `collabdocs-load`, port 3195); `tests/run.js` runs it in the order api, load, stack. Full `npm test` (default clone mode, working tree with load wired in): api 38/38, load 2/2, stack 14/14, exit 0, 8 m 21 s (501 s).
- Phase 2 must not start until Phase 1 is approved.

## 6. Working rules
- The user is the Software Architect and approves every architecture decision. Present 2-4 options with trade-offs and a recommendation, then wait. Nothing is decided until explicitly approved.
- One sub-phase at a time; do not start the next until approved.
- Every report starts with a separate section "Decisions that need your approval".
- When asked to change the decision log, output the ENTIRE file.
- Language is English everywhere: chat with the architect, code, code comments, file names and project documents. Never put Hebrew in code or code comments.
- Every coding exercise gets a test; every acceptance criterion needs an automated test.
- Separate "proven by a test" from "assumed".
- "Constraints: do not yet" items belong to later phases and must not be built in Phase 1: storage abstraction, auth, WebSockets, business-rule extraction, use cases/DTOs, Sentry/Datadog.
- Git: stage by explicit path with `git add -f`; never `git add -A`, `git commit -a` or force-push; show `git diff --cached --stat` before every commit; commit only when told; end commit messages with `Co-Authored-By: Claude Sonnet 5.5 <noreply@anthropic.com>`.

## 7. Git state (branch `CollabDoc`, parent repo `/home/asafgalili/git`)
- Committed: `e8fbb99` Phase 1f-1: README deploy fixes, AC6 clean-checkout test, handoff update; `90a7068` Phase 1e; `310f810` Handoff: language rule is English; `52192a7` Phase 1: handoff summary; `070da1f` Phase 1d; `ede88c1` Phase 1c (with 1a, 1b); `0a9ca52` Add HowToWork.md agent working agreement; `a5f69e2` Phase 0: add handoff document.
- Staged: nothing. Modified, not committed (1f-2): this file, `package.json` (script `test:load`), `tests/run.js` (runs the load test). New, not committed: `tests/load/load.test.js`, `phase1-summary.md`.
- Modified and deliberately left out: `HowToWork.md`, `phase0.md`. Untracked and unrelated: `../../algorithms/test.cpp`, `../../c++/claude_schduler/`.
- The parent `.gitignore` starts with `*`, so new files need `git add -f <explicit path>`.

## 8. First message for the next session
> Read HowToWork.md, phase1-handoff.md, phase1-decisions.md and phase1-spec.md in the project root. Do not start work. Confirm in a few lines what you understood (current state, what remains, the working rules), list any ambiguity as questions, then wait for my instruction.
