# Phase 2 summary (input for Phase 3)

Sources of truth: `architecture-decisions.md` (every decision in the 5-field format, the Phase 2 requirements, contract changes C1-C14, and the **approved as-built cumulative diagram** at the top of the file, which includes sub-phase 2e). Sub-phase history and working notes: `phase2-handoff.md`. Option analysis: `phase2-plan.md` (2a-2d) and `phase2e-plan.md` (2e). Together with `architecture-decisions.md`, this file is the sole input for a fresh Phase 3 session. It keeps "proven by a test" and "assumed" apart.

## 1. Requirements (Phase 2)
In Phase 2 documents, FRn/NFRn mean Phase 2 ids; Phase 1 ids carry the prefix P1-.

| Id | Requirement | How it is met |
|---|---|---|
| FR1 | Register, log in, log out; every document operation needs valid credentials | **WorkOS AuthKit** proves identity (email/password and Google); our own opaque session afterwards (P2-E1, P2-E13, P2-D2b), AC1, AC2 |
| FR2 | Each user reaches only their own documents | Owner filter on every document route and on socket `join` (P2-D2b, P2-D3c), AC4 |
| FR3 | Edits reach the same document's other sessions in near real time | Socket.IO + Redis pub/sub, deltas, R1-R6 (P2-D3, P2-D3b), AC5, AC6 |
| FR4 | Errors and operational signals observable without raw logs | Prometheus + Alertmanager + Grafana (P2-D4, P2-S8), AC7 |
| NFR1 | Login p95 < 200 ms at MVP scale. **Redefined in 2e (P2-E2):** our server's callback time, WorkOS call excluded | Measured p95 20.8 ms at 6 logins/s through nginx against the fake WorkOS (load test) |
| NFR2 | Edit-to-peer p95 < 500 ms | Asserted by AC5 (cross-replica and through nginx) |
| NFR3 | ≥ 1% 5xx over 1 min detectable within 5 min | `HighErrorRate`, about 2.5 min by design; "detectable" = visible, not delivered (P2-D4 M2) |
| NFR4 | 10x MVP without re-architecture | Argued from sizing math only (not tested); 2e removed the scrypt CPU cost from login |
| NFR5 | Combined SLA meets the chosen market's target | **99.75% (Redis soft) / 99.65% (strict)** with WorkOS ≥ B2C 99.5% (P2-D5 as updated by P2-E5, P2-S13 F1), AC9 |

Quality-attribute ranking: Performance > Resilience > Scalability > Consistency > Maintainability.

## 2. What was decided (all approved by the Software Architect)
Full text, Considered, Tradeoff and Revisit when (DRAFT) are in `architecture-decisions.md`, Phase 2 section.

### 2a-2d (2026-11-12 to 2026-11-14)
- **P2-D1 Market:** B2C (individuals, freemium). No SSO or compliance.
- **P2-D2 Auth (superseded in 2e for provider and hashing):** own `users` and `sessions` tables, opaque 32-byte token in an `HttpOnly; SameSite=Lax` cookie, only its SHA-256 hash stored, 7-day expiry. The **session form is kept**; scrypt passwords are gone.
- **P2-D2b Auth rules:** 401 for any missing or invalid session (before validation); 404 (not 403) for another user's document; JSON-only writes; nginx rate limit on the auth endpoints. **Status order:** no/malformed cookie → 401; session lookup fails → 503; no valid session → 401; then 400 / 404 / 409 / 503. (The generic login 401 and the 409 duplicate email moved to WorkOS's page in 2e.)
- **P2-D3 Real-time:** Socket.IO (websocket transport only) in the app process, one room per document, Redis pub/sub adapter for cross-replica fan-out. Redis is a **soft** dependency.
- **P2-D3b Conflict model:** live apply on a matching base; the Phase 1 conditional PUT (version/409) stays the only arbiter; deltas every 100 ms, persistence on the 1 s debounce; full SHA-256 hashes; client rules R1-R6.
- **P2-D3c Channel auth:** cookie + Origin check at the handshake; ownership on `join`; logout disconnects that session's sockets; a 60 s sweep disconnects sockets of deleted or expired sessions.
- **P2-D4 Monitoring:** self-hosted Prometheus (15 s scrape), Alertmanager (no notification channel), Grafana (read-only). Rules: `HighErrorRate`, `ReplicaDown`, `RealtimeFanoutDegraded`. JSON `/metrics` kept; internal-only `/metrics/prometheus`.
- **P2-D5 SLA (updated in 2e):** App × DB × WorkOS (× Redis when strict) = 99.75% / 99.65% against B2C 99.5%: **met**. A model, not a measurement.
- **Spec-step choices:** P2-S1 to P2-S9 (2a: A1-A9; 2b: B1-B13; 2c: M1-M14; 2d: V0-V5).

### 2e WorkOS identity (2026-11-16; reopened P2-D2)
- **P2-E1:** WorkOS AuthKit (hosted page) for identity, email/password and Google; **our own sessions stay**, so logout revokes at once and closes sockets.
- **P2-E2:** NFR1 redefined (our callback time, WorkOS excluded). **P2-E3:** a fake WorkOS for the AC tests, an opt-in test against WorkOS staging, Google sign-in checked by hand. **P2-E4:** HTTPS is a go-live requirement (not built). **P2-E5:** SLA with WorkOS. **P2-E6:** shared Google credentials in staging; our own Google OAuth client before go-live. **P2-E8:** our logout also ends the WorkOS session; WorkOS-side deletions/revocations are **not** received (open risk, README runbook). **P2-E9:** contracts C11-C14 and migration 003. **P2-E10:** the 2e plan.
- **P2-E13 (replaces P2-E7, P2-E11, P2-E12):** no real users, so **no import**: the data was backed up and wiped (`scripts/wipe-data.sh`), and **WorkOS is the only login** (no rollback flag, no passwords stored).
- **Spec-step choices:** P2-S10 (L1 plain `fetch`, no SDK; L2; L3 as simplified by W2: users matched by WorkOS id only; L4 `PUBLIC_ORIGIN`), P2-S11 (return path, database checked before WorkOS, 3 s WorkOS timeout, error reasons, metrics, test-stack DNS fix), P2-S12 (W1 wipe script, W2 migration 004, W3 deploy test with the fake WorkOS, W4 staging test kept), P2-S13 (F1-F4).
- **Contract changes:** C1-C10 (2a-2d) and **C11-C14** (2e): `POST /api/auth/register` and `POST /api/auth/login` removed; `GET /api/auth/login[?provider=google][&next=]` (302 to WorkOS); `GET /api/auth/callback` (session cookie and 302 back, or `/login.html?error=<reason>`, 503 when the database is down); logout `200 { logoutUrl }`.

## 3. Architecture (as built)
The approved as-built diagram is the **"Architecture diagram (cumulative)"** section at the top of `architecture-decisions.md` (P2-S13 F2). In short: browser pages (`login.html`, `index.html`, `doc.html`) → nginx (HTTP, WebSocket, rate limit) → two stateless Node 22 replicas (Express, WorkOS redirect and callback, own session cookie, Socket.IO) → PostgreSQL 16 (documents, users with a WorkOS id and no passwords, sessions) and Redis 7 (pub/sub only). External: **WorkOS AuthKit** (hosted sign-in; the app calls its API once per login) and Google behind it. Operations: one-shot `schema` migrations (001-004), hourly `backup` (no session rows), one-off `wipe-data.sh`, Prometheus → Alertmanager, Grafana. One Docker Compose host. Handlers still call `pg`, Socket.IO, Redis, prom-client and the WorkOS API directly: **no abstraction layer yet** (that is Phase 3).

## 4. Status
Phase 2 is complete including 2e. Sub-phases 2a (`a15ba58`), 2b (`5b8ceea`), 2c (`13c19c0`) and 2d (`669bae3`) are committed on branch `CollabDoc`; **2e is one commit "Phase 2e: WorkOS identity" (P2-S13 F4), made only when the architect says so.** Not pushed.

### Proven by an automated test
| Claim | Test | Last result and limits |
|---|---|---|
| AC1 account creation (first WorkOS login), login, logout with real revocation and the WorkOS logout URL | `api/auth.test.js` | Pass, against the fake WorkOS |
| AC1 checks (2) and (3): no password material for any user (no password column, WorkOS id on every row) | `stack/auth.test.js` | Pass. Check (1), salted hashes on the legacy path, was removed with that path (P2-E13) |
| Login flow security: state cookie, wrong/missing state, code used twice, return path same-origin only | `api/auth.test.js`, `api/ui-login.test.js` | Pass |
| L3: users matched by WorkOS id only; an email already in use gives `account_conflict` | `api/auth.test.js` | Pass |
| WorkOS unreachable: login page with "unavailable", existing sessions keep working | `stack/auth.test.js` | Pass (fake WorkOS stopped) |
| AC2 unauthenticated → 401; database down with a valid session → 503, also on the callback | `api/auth-required.test.js`, `stack/auth.test.js` | Pass |
| AC3 handshake rejects unauthenticated or foreign-Origin; logout disconnects | `api/realtime-auth.test.js` | Pass |
| AC4 no access to another user's documents (list, GET, PUT, DELETE, `join`) | `api/ownership.test.js`, `api/realtime-auth.test.js` | Pass |
| AC5 peers see edits, p95 < 500 ms, cross-replica and through nginx; R1-R6 | `api/realtime.test.js`, `api/ui-realtime.test.js` | Pass. R1-R6 in a fake DOM |
| AC6 broadcasts isolated per document and per user | `api/realtime.test.js` | Pass |
| AC7 5xx spike fires `HighErrorRate` within 5 min and reaches Alertmanager; `ReplicaDown`; rule unit tests | `stack/monitoring.test.js` (with `promtool test rules`) | Pass (test stacks set Prometheus's DNS search domain, P2-S11) |
| AC8 Phase 1 tests pass with credentials | the whole `npm test` | Pass |
| AC9 SLA table recomputed, conclusion matches B2C | `docs/sla.test.js` | Pass (2/2, includes a self-test with 5 broken copies of the new chosen rows) |
| NFR1 callback p95 < 200 ms at 6 logins/s, through nginx | `load/load.test.js` | p95 20.8 ms; includes the call to the fake WorkOS (about 1 ms), so slightly overstated |
| Phase 1 AC5 write load (100 writes/s asserted; 400 report-only) | `load/load.test.js` | Pass |
| Wipe: refuses without `--yes`; a readable dump with the old rows before emptying the tables; schema and migrations kept | `stack/wipe.test.js` | Pass |
| Redis down or hung; socket reconnects after a replica crash; session sweep; backups exclude session rows | `stack/realtime-redis-degraded`, `failover`, `realtime-session-sweep`, `backup` tests | Pass |
| Deploy from the README block (with the fake WorkOS values in `.env`) | `stack/deploy.test.js` | Pass (worktree mode, 14 s, warm image cache); clone mode is run after the 2e commit |
| Suite (docs + api) passes from a clean checkout | `stack/clean-checkout.test.js` | Fails until the 2e commit exists (it clones the committed state, which lacks the new files); run again after the commit |
| Real WorkOS staging: localhost callback URIs accepted, unregistered refused; hash import (historical) | `npm run test:workos` (opt-in, skipped without keys) | Pass 2/2 on 2026-11-16 (rotated staging key) |

Last full run: (`DEPLOY_SOURCE=worktree npm test`, 2026-11-16) docs 2/2, api 89/89, load 3/3, stack 27/28; the one failure is clean-checkout, expected before the commit. NFR1 callback p95 20.8 ms (360/360 logins made a session); `HighErrorRate` fired 76 s after Postgres stopped.

### Measured or checked by hand (not part of `npm test`)
- Fresh-machine deploy (P1-NFR5): 44 s in 2d (one-off, this machine's connection); not repeated in 2e.
- 2e-1 on WorkOS staging: hash import accepted (salt read as bytes); Google sign-in **links** to an imported user with the same email in both import modes and marks the email verified.
- 2e-2: the architect's manual check against WorkOS staging (email/password, Google, logout re-prompts, return to the document).
- 2e-3: migration 004's guard stops on a database with users without a WorkOS id (scratch database). The dev stack was backed up (`backups/manual/collabdocs-pre-wipe-20261116T144500Z.dump`, restore checked: 3 users, 4 documents), wiped and upgraded.
- 2e-4: the architect's check on the dev stack after the wipe passed (2026-11-16): Google sign-in and document persistence after reload, logout asks for credentials again, a new email/password account sees an empty list. The optional check (email sign-in with the Google address links to the same account) was skipped.

### Assumed (not proven by a test)
- **NFR4 (10x):** argued from sizing math only.
- **The SLA figures** are the worksheet's model; the WorkOS factor is the worksheet baseline, not WorkOS's published SLA.
- **The fake WorkOS matches the real API** between opt-in runs; Google sign-in is never tested automatically.
- Login latency under concurrent write load was not measured; the user-facing login time (WorkOS and Google pages) is not measured at all.
- The diagram was rendered with Mermaid 10.9.1 in a browser, not checked on GitHub.
- macOS and Windows/WSL are untested (Linux only).

## 5. Known shortcuts and gaps
- **No TLS** (P2-E4: a go-live requirement). Our own Google OAuth client is also a go-live step (P2-E6).
- **Open risk P2-E8:** a user deleted or a session revoked in the WorkOS dashboard keeps access through our session for up to 7 days unless the README runbook "Removing a user" is followed.
- **Login depends on WorkOS:** an outage blocks new logins (existing sessions keep working); there is no fallback login. Deploying from the README needs a WorkOS environment.
- **L3 limit:** a user whose WorkOS account is deleted and re-created with the same email cannot reach the old account without a manual database change (P2-S12 W2).
- **No notification channel**; **monitoring on the same host**; **host-level single point of failure**.
- **Late replay after a paused Redis** (harmless by R1); **ASCII-only emails** (now also for WorkOS users); **sessions never cleaned** until the same user logs in again; **rate limit keyed on the client address**.
- nginx-generated 502/504 are not counted in app metrics; an exact 1.000% error rate may not alert (M1).
- Carried from Phase 1: replica address swap after a restart-policy restart; first POST to a hung replica can 504; documents over about 64 KB not tested; `X-Probe` hides requests from metrics.
- A restore logs every user out (sessions are not backed up).
- `scripts/workos-hash.js` and the historical hash-import staging check are kept until the architect decides.
- Test stacks override Prometheus's DNS search domain (a host resolver issue on this machine, P2-S11); real deployments do not.

## 6. What Phase 3 must keep stable
- **Document shape:** `{ id, title, content, version, createdAt, updatedAt }` (`ownerId` not exposed).
- **Route paths:** `GET/POST /api/docs`, `GET/PUT/DELETE /api/docs/:id`, `GET /api/auth/login`, `GET /api/auth/callback`, `POST /api/auth/logout`, `GET /api/auth/me`, `/socket.io/`, `/healthz`, `/metrics`, `/metrics/prometheus` (internal only), with the C1-C14 status codes, bodies and redirects (including the callback's error reasons and the `next` return path).
- **The version/409 mechanism:** PUT requires `version`; a stale one gets 409 `{ "error": "Version conflict", "currentVersion": n }`; missing or invalid gets 400. The conditional PUT is the only arbiter.
- **The auth status order:** 401 → 503 → 401 → 400/404/409/503; the callback checks the database before calling WorkOS.
- **Identity:** WorkOS proves identity; our opaque session (cookie `sid`, SHA-256 hash in `sessions`) authorizes every request; WorkOS tokens never authorize our requests; logout revokes at once and closes the session's sockets. Configuration: `WORKOS_API_KEY`, `WORKOS_CLIENT_ID`, `WORKOS_API_URL`, `PUBLIC_ORIGIN`.
- **The R1-R6 client rules** and the `edit { docId, base, from, to, text }` / `saved { docId, version, hash }` messages (full SHA-256 hashes).
- **The AC tests:** every AC1-AC9 test and the Phase 1 tests keep their meaning. A refactor must pass `npm test` unchanged (or with changes the architect approves). The fake WorkOS (`tests/helpers/fake-workos.js`) is the test double for the identity provider; an abstraction in Phase 3 must keep it usable.

## 7. How to run the whole suite
Prerequisites: Linux, Docker with Compose v2, Node 22, network access for image pulls. No `.env` is needed for `npm test` (the test helpers set their own project names, ports, password and fake WorkOS values).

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
Opt-in, against a real WorkOS staging environment (reads `WORKOS_API_KEY` and `WORKOS_CLIENT_ID` from `.env`):
```bash
npm run test:workos
```
Single groups:
```bash
npm run test:docs
```
```bash
npm run test:load
```
`npm run test:api` and `npm run test:stack` expect a running test stack; `npm test` starts and removes it (project `collabdocs-test`, port 3180, with the fake WorkOS; load stack `collabdocs-load`, port 3195). A full run takes about 15 minutes, mostly the monitoring stack test waiting for `HighErrorRate`.
