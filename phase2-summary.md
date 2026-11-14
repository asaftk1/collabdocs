# Phase 2 summary (input for Phase 3)

Sources of truth: `architecture-decisions.md` (every decision in the 5-field format, the Phase 2 requirements, contract changes C1-C10, and the **approved as-built cumulative diagram** at the top of the file). Sub-phase history and working notes: `phase2-handoff.md`. Option analysis: `phase2-plan.md`. Together with `architecture-decisions.md`, this file is the sole input for a fresh Phase 3 session. It keeps "proven by a test" and "assumed" apart.

## 1. Requirements (Phase 2)
In Phase 2 documents, FRn/NFRn mean Phase 2 ids; Phase 1 ids carry the prefix P1-.

| Id | Requirement | How it is met |
|---|---|---|
| FR1 | Register, log in, log out; every document operation needs valid credentials | Custom auth (P2-D2, P2-D2b), AC1, AC2 |
| FR2 | Each user reaches only their own documents | Owner filter on every document route and on socket `join` (P2-D2b, P2-D3c), AC4 |
| FR3 | Edits reach the same document's other sessions in near real time | Socket.IO + Redis pub/sub, deltas, R1-R6 (P2-D3, P2-D3b), AC5, AC6 |
| FR4 | Errors and operational signals observable without raw logs | Prometheus + Alertmanager + Grafana (P2-D4, P2-S8), AC7 |
| NFR1 | Login p95 < 200 ms at MVP scale | Measured p95 58 ms at 6 logins/s (P2-S9 V1) |
| NFR2 | Edit-to-peer p95 < 500 ms | Asserted by AC5 (cross-replica and through nginx) |
| NFR3 | ≥ 1% 5xx over 1 min detectable within 5 min | `HighErrorRate`, about 2.5 min by design, 92 s measured; "detectable" = visible, not delivered (P2-D4 M2) |
| NFR4 | 10x MVP without re-architecture | Argued from sizing math only (not tested) |
| NFR5 | Combined SLA meets the chosen market's target | 99.85% (Redis soft) / 99.75% (strict) ≥ B2C 99.5% (P2-D5), AC9 |

Quality-attribute ranking: Performance > Resilience > Scalability > Consistency > Maintainability.

## 2. What was decided (all approved by the Software Architect)
Full text, Considered, Tradeoff and Revisit when (DRAFT) are in `architecture-decisions.md`, Phase 2 section.
- **P2-D1 Market:** B2C (individuals, freemium). No SSO or compliance.
- **P2-D2 Auth:** custom: own `users` and `sessions` tables, opaque 32-byte token in an `HttpOnly; SameSite=Lax` cookie, only its SHA-256 hash stored, 7-day expiry, scrypt password hashing (`node:crypto`).
- **P2-D2b Auth rules:** 401 for any missing or invalid session (before validation); 404 (not 403) for another user's document; generic login 401; 409 duplicate email; JSON-only writes; nginx rate limit on login/register. **Status order:** no/malformed cookie → 401; session lookup fails → 503; no valid session → 401; then 400 / 404 / 409 / 503.
- **P2-D3 Real-time:** Socket.IO (websocket transport only) in the app process, one room per document, Redis pub/sub adapter for cross-replica fan-out. Redis is a **soft** dependency.
- **P2-D3b Conflict model:** live apply on a matching base; divergence detected; the Phase 1 conditional PUT (version/409) stays the only arbiter; deltas every 100 ms, persistence on the 1 s debounce; full SHA-256 hashes; client rules R1-R6.
- **P2-D3c Channel auth:** cookie + Origin check at the handshake; ownership on `join`; logout disconnects that session's sockets; a 60 s sweep disconnects sockets of deleted or expired sessions.
- **P2-D4 Monitoring:** self-hosted Prometheus (15 s scrape), Alertmanager (no notification channel), Grafana (read-only, provisioned dashboard). Rules: `HighErrorRate`, `ReplicaDown`, `RealtimeFanoutDegraded`. JSON `/metrics` kept; new internal-only `/metrics/prometheus`.
- **P2-D5 SLA:** App × DB × (in-process components = 1.0) = 99.85% (Redis soft), 99.75% (Redis strict), against B2C 99.5%: **met**. A model, not a measurement.
- **Spec-step choices:** P2-S1 to P2-S9 (2a: A1-A9; 2b: B1-B13; 2c: M1-M14; 2d: V0-V5).
- **Contract changes C1-C10** (table in `architecture-decisions.md`): auth on every `/api/docs*` route, per-user lists, 404 for others' documents, `DELETE /api/docs/:id`, `/api/auth/register|login|logout|me`, the `/socket.io/` channel, `/metrics/prometheus`.

## 3. Architecture (as built)
The approved as-built diagram is the **"Architecture diagram (cumulative)"** section at the top of `architecture-decisions.md` (P2-S9 V0). In short: browser pages (`login.html`, `index.html`, `doc.html`) → nginx (HTTP, WebSocket, rate limit) → two stateless Node 22 replicas (Express, custom auth, Socket.IO) → PostgreSQL 16 (documents, users, sessions) and Redis 7 (pub/sub only). Operations: one-shot `schema` migrations, hourly `backup` (no session rows), Prometheus → Alertmanager, Grafana. One Docker Compose host. Handlers still call `pg`, Socket.IO, Redis and prom-client directly: **no abstraction layer yet** (that is Phase 3).

## 4. Status
Phase 2 is complete: sub-phases 2a (`a15ba58`), 2b (`5b8ceea`), 2c (`13c19c0`) and 2d (the commit that adds this file) are committed on branch `CollabDoc`. Not pushed.

### Proven by an automated test
| Claim | Test | Last result and limits |
|---|---|---|
| AC1 account creation, login, logout (revocation real; salted hashes) | `api/auth.test.js`, `stack/auth.test.js` | Pass |
| AC2 unauthenticated → 401, distinguishable; DB down with a valid session → 503 | `api/auth-required.test.js`, `stack/auth.test.js` | Pass |
| AC3 real-time handshake rejects unauthenticated or foreign-Origin; logout disconnects | `api/realtime-auth.test.js` | Pass |
| AC4 no access to another user's documents (list, GET, PUT, DELETE, `join`) | `api/ownership.test.js`, `api/realtime-auth.test.js` | Pass |
| AC5 peers see edits, p95 < 500 ms, cross-replica and through nginx; R1-R6 | `api/realtime.test.js`, `api/ui-realtime.test.js` | Pass. R1-R6 in a fake DOM |
| AC6 broadcasts isolated per document and per user | `api/realtime.test.js` | Pass |
| AC7 5xx spike fires `HighErrorRate` within 5 min and reaches Alertmanager; `ReplicaDown`; rule unit tests | `stack/monitoring.test.js` (with `promtool test rules`) | Pass. Fired 92 s after Postgres stopped; `ReplicaDown` 12 s |
| AC8 Phase 1 tests pass with credentials | the whole `npm test` | Pass |
| AC9 SLA table recomputed, conclusion matches B2C | `docs/sla.test.js` | Pass (2/2, includes a self-test with 5 broken copies) |
| NFR1 login p95 < 200 ms at 6 logins/s, through nginx | `load/load.test.js` | p95 58 ms (53 ms in the full run). Logins alone, same-machine generator |
| Phase 1 AC5 write load (100 writes/s asserted; 400 report-only) | `load/load.test.js` | Pass |
| Redis down or hung: only cross-replica live updates degrade | `stack/realtime-redis-degraded.test.js` | Pass (proves the SLA "soft" reading) |
| Socket reconnects after a replica crash | `stack/failover.test.js` | Pass |
| Session sweep disconnects dead sessions on both replicas | `stack/realtime-session-sweep.test.js` | Pass |
| Backups exclude session rows; restore works | `stack/backup.test.js` | Pass |
| Suite (docs + api) passes from a clean checkout | `stack/clean-checkout.test.js` | Passes on the committed state |
| Deploy from the README block | `stack/deploy.test.js` | Pass (warm image cache in the suite) |

Last full run (`DEPLOY_SOURCE=worktree npm test`, before the 2d commit): docs 2/2, api 82/82, load 3/3, stack 25/26; the one failure was clean-checkout, which could pass only after the commit and is re-run in clone mode after it (result in `phase2-handoff.md`).

### Measured by hand (not part of `npm test`)
- **Fresh-machine deploy (P1-NFR5, 10 min): 44 s**, one run of `stack/deploy.test.js` on an isolated Docker daemon with an empty image store (7 images, about 1.4 GB). **A one-off on this machine's internet connection**, not a general figure (P2-S9 V2).
- The architect's manual checks passed: two-tab real-time editing in a real browser (2b); the Grafana dashboard and a firing alert (2c).

### Assumed (not proven by a test)
- **NFR4 (10x):** argued from sizing math only. No real-time load test (1,500 sockets, 4,000 msgs/s) was run.
- **The SLA figures** are the worksheet's model. The DB baseline assumes managed Postgres; ours is a container on the same host.
- Login latency under concurrent write load was not measured.
- The diagram was rendered with Mermaid 10.9.1 in a browser, not checked on GitHub.
- macOS and Windows/WSL are untested (Linux only).

## 5. Known shortcuts and gaps
- **No TLS.** Plain HTTP; cookies travel unencrypted; `COOKIE_SECURE` is unset (P2-D2b, P2-S6).
- **No notification channel.** Alerts are visible in Alertmanager and Grafana, but nobody is notified (P2-S8 M2).
- **Monitoring on the same host.** If the host goes down, monitoring goes down with it and nothing alerts (P2-D4).
- **Host-level single point of failure.** One host, one nginx, one Postgres, one Redis; the two replicas are not independent.
- **Late replay after a paused Redis.** Edits sent while Redis hung can reach the other replica late after it resumes; harmless because R1 applies a delta only on its exact base (P2-S7 B1).
- **ASCII-only emails** (P2-S5 A3).
- **Sessions are never cleaned** until the same user logs in again; no cleanup job (P2-S5 A4).
- **Rate limit keyed on the client address:** users behind a shared address share a budget (P2-S5 A1).
- Email enumeration on registration (409 for an existing email).
- nginx-generated 502/504 are not counted in app metrics; an exact 1.000% error rate may not alert (M1).
- Carried from Phase 1: replica address swap after a restart-policy restart (`docker compose restart nginx`); first POST to a hung replica can 504; documents over about 64 KB not tested; `X-Probe` hides requests from metrics.
- A restore logs every user out (sessions are not backed up, by design).

## 6. What Phase 3 must keep stable
- **Document shape:** `{ id, title, content, version, createdAt, updatedAt }` (`ownerId` not exposed).
- **Route paths:** `GET/POST /api/docs`, `GET/PUT/DELETE /api/docs/:id`, `POST /api/auth/register|login|logout`, `GET /api/auth/me`, `/socket.io/`, `/healthz`, `/metrics`, `/metrics/prometheus` (internal only), with the C1-C10 status codes and bodies.
- **The version/409 mechanism:** PUT requires `version`; a stale one gets 409 `{ "error": "Version conflict", "currentVersion": n }`; missing or invalid gets 400. The conditional PUT is the only arbiter.
- **The auth status order:** 401 → 503 → 401 → 400/404/409/503.
- **The R1-R6 client rules** and the `edit { docId, base, from, to, text }` / `saved { docId, version, hash }` messages (full SHA-256 hashes).
- **The AC tests:** every AC1-AC9 test and the Phase 1 tests keep their meaning. A refactor must pass `npm test` unchanged (or with changes the architect approves).

## 7. How to run the whole suite
Prerequisites: Linux, Docker with Compose v2, Node 22, network access for image pulls. No `.env` is needed for tests (the test helpers set their own project names, ports and password).

From a checkout of the committed state (default: the deploy and clean-checkout tests clone the committed repository):
```bash
npm ci
```
```bash
npm test
```
To test uncommitted changes in the working tree:
```bash
DEPLOY_SOURCE=worktree npm test
```
Single groups:
```bash
npm run test:docs
```
```bash
npm run test:load
```
`npm run test:api` and `npm run test:stack` expect a running test stack; `npm test` starts and removes it (project `collabdocs-test`, port 3180; load stack `collabdocs-load`, port 3195). A full run takes several minutes, mostly the monitoring stack test waiting for `HighErrorRate`.
