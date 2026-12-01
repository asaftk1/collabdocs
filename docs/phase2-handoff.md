# Phase 2 handoff (CollabDocs)

Source of truth: `architecture-decisions.md` (decision log, Phase 2 requirements, contracts C1-C14, approved as-built diagram including 2e). The input for Phase 3 is `phase2-summary.md` together with `architecture-decisions.md`. This file is a short status and orientation note; if it disagrees with them, they win. Option analysis: `phase2-plan.md` (2a-2d), `phase2e-plan.md` (2e). Rules of work: `HowToWork.md`.

## 1. Decisions (one line each; all approved by the Software Architect)
- **P2-D1** Market B2C (individuals, freemium); no SSO or compliance.
- **P2-D2** Custom auth: `users` and `sessions` in Postgres, opaque token in an `HttpOnly; SameSite=Lax` cookie, SHA-256 token hash stored, scrypt passwords, 7-day sessions. **Superseded in 2e** for provider and hashing (P2-E1, P2-E13); the session form is kept.
- **P2-D2b** 401 before validation; 404 for others' documents; generic login 401; 409 duplicate email; JSON-only writes; nginx rate limit; status order 401 → 503 → 401 → 400/404/409/503; TLS is a known gap.
- **P2-D3** Socket.IO (websocket only) in the app, room per document, Redis pub/sub adapter, Redis a soft dependency.
- **P2-D3b** Live apply on matching base, first save wins (version/409 kept), deltas every 100 ms, 1 s persistence, R1-R6, full SHA-256.
- **P2-D3c** Cookie + Origin at the handshake, ownership on `join`, logout disconnects, 60 s session sweep.
- **P2-D4** Prometheus + Alertmanager + Grafana; JSON `/metrics` kept; `/metrics/prometheus` internal only; NFR3 "detectable" = visible.
- **P2-D5** SLA, updated in 2e: 99.75% (Redis soft) / 99.65% (strict) with WorkOS ≥ B2C 99.5%: met (before 2e: 99.85% / 99.75%).
- **P2-S1-S4** ownerless documents at migration, test tooling, 503 "retrying" UX, base diagram label fix.
- **P2-S5 (A1-A8), P2-S6 (A9)** 2a details: rate limit per address, JSON-only writes, ASCII emails, 7-day sessions with no cleanup job, exact paths, JSON errors, logout with DB down, duplicate cookies; sessions excluded from backups (built in 2d).
- **P2-S7 (B1-B13)** 2b details: late replay after hung Redis accepted, sweep, dirty tab diverges, 1/s resync, draft liveness, PING watchdog, and others.
- **P2-S8 (M1-M14)** 2c details: "about 1%", no notification channel, route templates, read-only Grafana on 127.0.0.1, `ReplicaDown` without wait, fan-out warning, pinned versions, and others.
- **P2-S9 (V0-V5)** 2d: as-built diagram approved; NFR1 test (logins alone); deploy time one-off measurement (44 s); SLA test parses the decisions file; sessions not backed up; clean-checkout also runs the SLA test.
- **2e (2026-11-16):** **P2-E1** WorkOS AuthKit for identity, own sessions kept; **P2-E2** NFR1 = our callback time; **P2-E3** fake WorkOS + opt-in staging test; **P2-E4** HTTPS before go-live; **P2-E5** SLA with WorkOS; **P2-E6** shared Google credentials in staging, own client before go-live; **P2-E8** logout ends the WorkOS session, WorkOS-side changes not received (open risk); **P2-E9** C11-C14, migration 003; **P2-E10** 2e plan; **P2-E13** no import: backup, wipe, WorkOS only (supersedes **P2-E7, P2-E11, P2-E12** and check (c)); **P2-S10** L1-L4; **P2-S11** 2e-2 findings; **P2-S12** W1-W4; **P2-S13** F1-F4.

## 2. Status per sub-phase
- **2a Identity and ownership** (`a15ba58`): migration 002, auth endpoints, sessions, owner filter, `DELETE`, `login.html`, Phase 1 tests updated for credentials. AC1, AC2, AC4, AC8.
- **2b Real-time** (`5b8ceea`): Socket.IO, Redis fan-out, nginx WebSocket location, R1-R6 client rules, draft liveness, 503 retrying, session sweep. AC3, AC5, AC6. The architect's manual two-tab browser check passed.
- **2c Monitoring** (`13c19c0`): `/metrics/prometheus`, Prometheus, Alertmanager, Grafana, alert rules with promtool tests. AC7. The architect's manual check of the dashboard and a firing alert passed.
- **2d Verification and documentation** (`669bae3`): NFR1 login test in the load test; sessions excluded from backups with a test; SLA test (AC9) in `tests/docs`; clean-checkout runs it; fresh-machine deploy measured; as-built diagram approved.
- **2e WorkOS identity** (one commit "Phase 2e: WorkOS identity", when the architect says so):
  - **2e-1 staging checks:** localhost callback accepted; hash import works; Google sign-in links to an imported user (and marks the email verified). Opt-in `tests/workos/staging.test.js`, helper `tests/workos/linking-check.js`.
  - **2e-2 login through WorkOS:** migration 003, `GET /api/auth/login`, `GET /api/auth/callback`, logout URL, fake WorkOS in the test stacks, new `login.html`. The architect's manual check against staging passed.
  - **2e-3 WorkOS only:** `scripts/wipe-data.sh`, migration 004 (no `password_hash`, WorkOS id required, guard), legacy path and flag removed. The architect's dev stack was backed up, wiped and upgraded.
  - **2e-4 verification and documentation:** SLA table with WorkOS, as-built diagram, README runbook "Removing a user", this handoff and `phase2-summary.md`.

## 3. Acceptance criteria and NFRs
| Item | State | Evidence |
|---|---|---|
| AC1 | done | `api/auth.test.js` (WorkOS flow, fake), `stack/auth.test.js` (checks 2 and 3: no password material) |
| AC2 | done | `api/auth-required.test.js`, `stack/auth.test.js` (DB down → 503, also on the callback) |
| AC3 | done | `api/realtime-auth.test.js` |
| AC4 | done | `api/ownership.test.js`, `api/realtime-auth.test.js` (`join`) |
| AC5 | done | `api/realtime.test.js` (p95 < 500 ms), `api/ui-realtime.test.js` (R1-R6, fake DOM) |
| AC6 | done | `api/realtime.test.js` |
| AC7 | done | `stack/monitoring.test.js` + promtool (fired 92 s after the stop) |
| AC8 | done | whole `npm test` |
| AC9 | done | `docs/sla.test.js` |
| NFR1 | done (redefined, P2-E2) | `load/load.test.js`: callback p95 20.8 ms at 6 logins/s (2d, before the redefinition: 58 ms) |
| NFR2 | done | via AC5 |
| NFR3 | done | via AC7 (visible, not delivered) |
| NFR4 | argued only | sizing math; no real-time load test |
| NFR5 | done | via AC9 (model, not measurement; 99.75% with WorkOS) |
| P1-NFR5 deploy < 10 min | measured once | 44 s on an empty image store, one-off on this machine's connection; the suite test is warm-cache |

## 4. Verification
- **Last full run on the 2e working tree** (`DEPLOY_SOURCE=worktree npm test`): (`DEPLOY_SOURCE=worktree npm test`, 2026-11-16) docs 2/2, api 89/89, load 3/3, stack 27/28; the one failure is clean-checkout, expected before the commit. NFR1 callback p95 20.8 ms (360/360 logins made a session); `HighErrorRate` fired 76 s after Postgres stopped.
- **Opt-in staging test** (`npm run test:workos`): Pass 2/2 on 2026-11-16 (rotated staging key)
- **After the 2e commit:** the clone-mode deploy and clean-checkout tests are run; the result is reported to the architect (not written into this committed file).
- **Mutation checks in 2e:** skipping the state check → `api/auth.test.js` fails; not storing the WorkOS session id → logout test fails; attaching by an unverified email → the (since removed) legacy-switch test failed; keeping `password_hash` → AC1 check (3) fails; wiping before the dump → `stack/wipe.test.js` fails (dump restores 0 users). Migration 004's guard checked by hand on a scratch database.
- **Mutation checks in 2d:** hash 8× slower → NFR1 test fails; session rows kept in the dump → backup test fails; 5 broken SLA copies → each rejected.
- **Not verified:** NFR4 at 10x; login latency under write load; the user-facing login time through WorkOS and Google; the diagram on GitHub's Mermaid renderer; macOS/Windows; production-scale traffic for the AC7 rule.

## 5. Known gaps (details in `phase2-summary.md` section 5)
No TLS (go-live gate) and no own Google OAuth client yet; **open risk P2-E8** (WorkOS-side deletions reach our sessions only through the README runbook); login depends on WorkOS (no fallback); README deploy needs a WorkOS environment; a re-created WorkOS account cannot reach its old row; no notification channel; monitoring on the same host; host-level single point of failure; late replay after a paused Redis; ASCII-only emails; sessions never cleaned until the user logs in again; rate limit keyed on the client address; nginx 502/504 not counted; `scripts/workos-hash.js` kept until the architect decides; Phase 1 carry-overs (address swap, 504 on the first POST to a hung replica, large documents untested, `X-Probe`).

## 6. Working rules
- The user is the Software Architect and approves every architecture decision: 2-4 options with trade-offs and a recommendation, then wait.
- One sub-phase at a time; every report starts with "Decisions that need your approval".
- English everywhere; no Hebrew in code or comments.
- Every acceptance criterion needs an automated test that runs from a clean checkout; separate "proven" from "assumed".
- Phase 3 is the abstraction layer. Phase 2's "do not yet" items still apply to later phases: no business-rule extraction (Phase 4), no use cases/DTOs/validators (Phase 5), no sharing (Phase 4).
- Git: stage by explicit path (`git add -f`, the parent `.gitignore` starts with `*`); never `git add -A`, `git commit -a` or force-push; show `git diff --cached --stat` before every commit; commit only when told; never stage `phases0-1-study-guide.md`, `.env`, `backups/` or anything outside `projects/CollabDocs`.
- Secrets: WorkOS keys live only in `.env`; never print the resolved Compose configuration (`docker compose config`), it contains them.

## 7. Git state (branch `CollabDoc`, parent repo `/home/asafgalili/git`)
- Phase 2 commits: 2e ("Phase 2e: WorkOS identity", once the architect authorizes it), `669bae3` 2d, `13c19c0` 2c, `5b8ceea` 2b, `a15ba58` 2a. Not pushed.
- Left out on purpose: `phases0-1-study-guide.md` (untracked), `HowToWork.md` (local, ignored). Unrelated: `../../algorithms/test.cpp`, `../../c++/claude_schduler/`.

## 8. First message for the next session
> Read HowToWork.md, phase2-summary.md and architecture-decisions.md in the project root (phase2-handoff.md for history). Do not start work. Confirm in a few lines what you understood (current state, what must stay stable, the working rules), list any ambiguity as questions, then wait for the Phase 3 worksheet.
