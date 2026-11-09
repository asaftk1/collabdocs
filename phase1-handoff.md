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
- 1d decisions: per-tab draft keys `collabdocs:draft:<id>:<tabId>`; Restore starts an ordinary autosave about 1 s later using the current version; only the newest leftover draft is offered (Restore removes the document's other drafts, Discard removes all of them).

## 2. Status per sub-phase
1a, 1b and 1c were committed together in `ede88c1`.
- **1a Data/API** (in `ede88c1`): Postgres storage, versioned PUT, 409/400/503 behavior, `crud` and `concurrency` api tests. Approved. Not verified: see 1b.
- **1b Platform** (in `ede88c1`): Compose stack, nginx, schema service, Dockerfile, failover/persistence/deploy stack tests, test wrapper. Approved. Not verified: original 502 (section 4), restart-policy address swap, real-clone and cold-cache deploy.
- **1c Observability** (`ede88c1`, message "Phase 1c: platform, observability, optimistic concurrency"): `/healthz` (1 s timeout), `/metrics`, JSON logs, `X-Probe` mute. Approved. Not verified: p95 against known latencies.
- **1d Frontend** (`070da1f`, "Phase 1d: frontend conflict handling and draft backup"): `public/doc.html` rewrite, `tests/helpers/editor.js`, `tests/api/ui-contract.test.js` (16 tests, mutation-checked). **The architect's manual browser checklist passed.** Not verified: large documents (keepalive/JSON limits).
- **Test counts at the last full run (1d state, `DEPLOY_SOURCE=worktree`):** api 38/38, stack 9/9, exit 0.
- **1e Operations: not started.** **1f Verification: not started.**

## 3. Acceptance criteria 1-6
| AC | State | Evidence |
|---|---|---|
| 1 Deploy from docs < 10 min | **partial** | `stack/deploy.test.js` passes, but only in `DEPLOY_SOURCE=worktree` mode (working-tree copy, cached images). A real `git clone` run and a cold-cache deploy time are unmeasured. |
| 2 State survives recreation | done | `stack/persistence.test.js` passes (db-recreate case run repeatedly). |
| 3 Concurrent saves | done | `api/concurrency.test.js` (50 rounds, one PUT per replica path) passes. |
| 4 Health + storage-loss detection | done | `stack/health.test.js` and `api/observability.test.js` pass (503 about 2.0 s against a 3 s limit). |
| 5 Load test | **not built** | `tests/load/load.test.js` does not exist yet (1f). |
| 6 Suite runs from clean checkout | **not built** | `stack/clean-checkout.test.js` does not exist yet (1f). |

## 4. Known gaps and unverified items
- The original 502 on a PUT through nginx while a replica was stopped (1b failover test 3) was never reproduced; cause unconfirmed. PUT retry was verified to work.
- After a restart-policy restart, replica addresses can swap and `/_replica/appN` can misroute (nginx resolves DNS only at start). Workaround: `docker compose restart nginx`. Documented, not fixed.
- NFR5 (10 min deploy) on a cold image cache: unmeasured.
- Storage-loss detection margin is small: about 2.0 s against the 3 s limit.
- The `/metrics` p95 value was not checked against known latencies (only that it moves).
- The `X-Probe` header lets any client hide a request from the log and metrics.
- Browsers limit keepalive requests to about 64 KB and Express's JSON limit is 100 KB; the sizing assumption was 20 KB documents. Larger documents were not tested.
- NFR4 (10x headroom) is argued from the log's math, not asserted by a test.
- The first POST to a hung replica returns 504 after the 5 s timeout (POST is deliberately not retried).
- UI logic is tested in a fake DOM; real layout, leave dialog, clipboard were checked manually only.

## 5. What remains
- **1e:** `backup` Compose service plus `scripts/backup.sh` (hourly `pg_dump -Fc`, write to a temp name then rename, `hourly/` keep 24, `daily/` keep 7 under `${BACKUP_DIR}`, default `./backups`), restore docs and off-host-copy warning in the README, `stack/backup.test.js`. Not done.
- **1f:** `load/load.test.js` (AC5), `stack/clean-checkout.test.js` (AC6), a full `npm test` on the committed state with `DEPLOY_SOURCE=clone`, and the phase summary. Not done.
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
- Committed: `070da1f` Phase 1d: frontend conflict handling and draft backup; `ede88c1` Phase 1c: platform, observability, optimistic concurrency; `0a9ca52` Add HowToWork.md agent working agreement; `a5f69e2` Phase 0: add handoff document.
- Staged: nothing (except this file once committed).
- Modified and deliberately left out: `HowToWork.md`, `phase0.md`. Untracked and unrelated: `../../algorithms/test.cpp`, `../../c++/claude_schduler/`.
- The parent `.gitignore` starts with `*`, so new files need `git add -f <explicit path>`.

## 8. First message for the next session
> Read HowToWork.md, phase1-handoff.md, phase1-decisions.md and phase1-spec.md in the project root. Do not start work. Confirm in a few lines what you understood (current state, what remains, the working rules), list any ambiguity as questions, then wait for my instruction.
