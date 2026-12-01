# Phase 2e plan: WorkOS identity

Decisions this plan implements: P2-E1 to P2-E9 in `architecture-decisions.md` (all approved on 2026-11-16). **The target diagram, the sub-phase split (2e-1 to 2e-4) and the test plan were approved by the Software Architect on 2026-11-16**, with one change to AC1 (the hash check is kept for the legacy path; two checks added), already applied below. The approval is recorded in `architecture-decisions.md` (P2-E10); this file is the working plan (like `phase2-plan.md`).

---

## 1. Target diagram (planned, not as-built)

Cumulative: the as-built Phase 0 + 1 + 2 diagram with the 2e changes on top. **Purple = new in 2e. Purple dashed border = an existing component changed in 2e.** Other colours as in the cumulative diagram (blue Phase 0, green Phase 1, orange Phase 2).

```mermaid
flowchart TB
  user([User])
  operator([Operator])

  subgraph PRES["Presentation layer: browser"]
    login["login.html<br/>Sign in + Continue with Google<br/>(links to /api/auth/login)"]
    idx["index.html<br/>own documents list + create<br/>log out: go to logoutUrl"]
    doc["doc.html<br/>textarea editor, 1 s autosave<br/>409 banner, Socket.IO client, R1-R6"]
  end

  subgraph EXT["External identity (SaaS, HTTPS)"]
    workos["WorkOS AuthKit<br/>hosted sign-in page<br/>email/password users, imported scrypt hashes<br/>WorkOS session"]
    google["Google OAuth<br/>staging: WorkOS shared credentials"]
  end

  subgraph EDGE["Edge layer: Docker Compose, one host"]
    nginx["nginx 1.27<br/>reverse proxy, WebSocket upgrade<br/>rate limit: /api/auth/login, /api/auth/callback<br/>/metrics/prometheus: 404"]
  end

  subgraph APP["Application layer: 2 stateless replicas, Node 22"]
    app1["app1<br/>Express 4: REST API + static files<br/>auth: login redirect, callback, own session cookie<br/>owner filter, Socket.IO, 60 s session sweep<br/>/healthz, /metrics, /metrics/prometheus"]
    app2["app2<br/>same image as app1"]
  end

  subgraph DATA["Data layer"]
    pg[("PostgreSQL 16<br/>documents + owner_id, version<br/>users + workos_user_id<br/>sessions + workos_session_id")]
    redis[("Redis 7<br/>pub/sub only, soft dependency")]
  end

  subgraph OPS["Operations"]
    schema["schema (one-shot)<br/>migrations incl. 003"]
    importer["user import (one-shot script)<br/>scrypt hash to PHC format"]
    backup["backup<br/>hourly pg_dump, no session rows"]
    prom["Prometheus<br/>alert rules"]
    am["Alertmanager"]
    graf["Grafana"]
  end

  user --> login
  user --> idx
  user --> doc
  login -- "HTTP: GET /api/auth/login (302 to WorkOS)<br/>GET /api/auth/callback (sets session cookie)" --> nginx
  user -- "HTTPS: hosted sign-in page (browser redirect)" --> workos
  workos -- "OAuth 2.0 redirect" --> google
  idx -- "HTTP + cookie: /api/docs, POST /api/auth/logout" --> nginx
  doc -- "HTTP + cookie: /api/docs/:id<br/>WebSocket + cookie: join, edit, saved" --> nginx
  nginx -- "HTTP and WebSocket, load-balanced" --> app1
  nginx -- "HTTP and WebSocket, load-balanced" --> app2
  app1 -- "HTTPS API: code exchange" --> workos
  app2 -- "HTTPS API: code exchange" --> workos
  app1 -- "SQL via pg pool" --> pg
  app2 -- "SQL via pg pool" --> pg
  app1 -- "pub/sub per document room" --> redis
  app2 -- "pub/sub per document room" --> redis
  schema -- "SQL DDL at start" --> pg
  importer -- "reads users" --> pg
  importer -- "HTTPS API: create users with hashes" --> workos
  backup -- "pg_dump" --> pg
  prom -- "scrape /metrics/prometheus" --> app1
  prom -- "scrape /metrics/prometheus" --> app2
  prom -- "firing alerts" --> am
  graf -- "PromQL" --> prom
  operator -- "runs once" --> importer
  operator -- "browser, 127.0.0.1 only" --> graf

  classDef p0 fill:#e8f0fe,stroke:#4a6fa5,color:#000
  classDef p1 fill:#e6f4ea,stroke:#3b7d4f,color:#000
  classDef p2 fill:#fde8d7,stroke:#c0612b,color:#000
  classDef p2e fill:#efe4fb,stroke:#6b3fa0,color:#000
  classDef p2echg fill:#ffffff,stroke:#6b3fa0,stroke-width:3px,stroke-dasharray:6 3,color:#000
  class workos,google,importer p2e
  class login,idx,nginx,app1,app2,pg,schema p2echg
  class doc p0
  class redis,prom,am,graf,operator p2
  class backup p1
```

**What to read on the board:**
- The **only new runtime dependency** is WorkOS (and Google behind it), and it sits on the **login path only**: the browser goes there to sign in, and the app calls it once per login to exchange the code. Every request after login uses our own session cookie, exactly as before (P2-E1).
- Changed: `login.html` (two buttons), `index.html` (logout follows `logoutUrl`, P2-E8), nginx (rate-limited paths, C12/C13), app1/app2 (login redirect, callback, logout URL), Postgres and `schema` (migration 003, P2-E9).
- New in Operations: the one-shot user import (P2-E7). It is run by hand once, not a Compose service.
- Not shown: the fake WorkOS service (test stack only, P2-E3); the rollback flag (P2-E7).
- Simplified to keep it readable: `doc.html` keeps its Phase 0 colour (unchanged in 2e); the Phase 2 details of unchanged components are shortened (full text in the cumulative diagram).

---

## 2. Sub-phase split

Each sub-phase follows the usual sequence: implement → tests → architect check → commit only when told.

| Sub-phase | Content | Gate (what must be true before the next one starts) |
|---|---|---|
| **2e-1 WorkOS staging checks** | The architect creates a WorkOS staging environment and gives the agent the staging API key and client id **in a local `.env` only (never committed)**. The agent builds the opt-in staging test (`npm run test:workos`) and runs: P2-E4 check (staging accepts the `http://localhost` callback URI); P2-E7 check (a): import one known-password user, then log in with that password. The architect runs P2-E7 check (b) by hand (Google sign-in with the same email) and the agent records whether WorkOS linked it. | All three results recorded in P2-E4 / P2-E7. **If localhost is refused or linking does not happen: stop and report to the architect** (consequences and options) before 2e-2. |
| **2e-2 Login through WorkOS** | Migration 003; fake WorkOS service in the test stack; `GET /api/auth/login`, `GET /api/auth/callback`, logout with `logoutUrl` (C11-C14); state cookie; `login.html` and `index.html` changes; nginx rate-limit paths; WorkOS-call latency histogram (P2-E2); rollback flag (custom path still selectable). Test helpers log in through the fake. | Full `npm test` passes (AC1-AC9 with the fake); architect's manual check: sign in with email/password and with Google against staging. |
| **2e-3 Backup, wipe, WorkOS only** (revised 2026-11-16, P2-E13; replaces "Import and cutover") | See section 5. | Full suite passes with WorkOS as the only login; the backup holds the old data; the tables are empty after the wipe. |
| **2e-4 Verification and documentation** | Full suite from a clean checkout; NFR1 callback load test; P2-D5 table replaced by the P2-E5 rows (AC9 test); as-built diagram; P2-D2 superseded note finalised; `phase2-summary.md` and `phase2-handoff.md` updated; runbook step for WorkOS-side deletions (P2-E8 open risk). | As-built diagram approved by the architect; summary approved. |

Out of 2e on purpose: TLS and our own Google client (go-live, P2-E4/P2-E6); WorkOS events (P2-E8); removing scrypt and `password_hash` (one release after cutover, P2-E7).

---

## 3. Test plan

"Fake" = the fake WorkOS service in the test stack (P2-E3). Every acceptance criterion keeps at least one automated test that runs from a clean checkout.

### 3.1 Acceptance criteria

| Item | Test change | Meaning change (needs the architect's approval) |
|---|---|---|
| **AC1** register, log in, log out | `api/auth.test.js` and `stack/auth.test.js`: first callback for a new fake user creates one `users` row (registration); second callback for the same user reuses it; logout deletes the session row, returns `logoutUrl`, and the old cookie then gets 401. **Three password checks (approved 2026-11-16):** **(1) legacy path:** the existing "salted password hashes" check stays, run with the rollback flag set to the custom path, for as long as the flag exists; **(2) WorkOS path:** no password material is stored for users created through WorkOS (`password_hash` is null, no other column holds a password or hash); **(3) removal step:** when the flag and scrypt are removed (one release after cutover, not in 2e), a test asserts that `password_hash` is cleared or dropped for imported users too, so no user row holds a hash; that test is added and must pass in the removal step, and check (1) is removed in the same step. | **Yes, approved:** the hash check is kept for the legacy path, and checks (2) and (3) are added. |
| **AC2** 401 / 503 | Unchanged tests; session created through the fake. Added: callback with the database down → 503, no cookie set. | No. |
| **AC3** handshake auth, logout disconnects | Unchanged; logout now also returns `logoutUrl`, sockets still close. | No. |
| **AC4** ownership | Unchanged; users logged in through the fake. Added: a user's documents are still theirs after the import (same `users.id`). | No. |
| **AC5, AC6** real-time | Unchanged (helpers log in through the fake). | No. |
| **AC7** monitoring | Unchanged. | No. |
| **AC8** Phase 1 tests with credentials | The shared helper `tests/helpers/http.js` logs in through the fake instead of `POST /api/auth/register`. | No. |
| **AC9** SLA | In 2e-4 the P2-D5 table gets the P2-E5 rows; `docs/sla.test.js` then checks them. | No. |
| **NFR1** (redefined, P2-E2) | `load/load.test.js`: 6 callbacks/s for 60 s through nginx against the fake, p95 < 200 ms. | Already approved (P2-E2). |

### 3.2 New tests
- **Login flow security:** wrong or missing state → redirect to `/login.html?error=…` and no session; a code used twice → second attempt fails; the state cookie is `HttpOnly`, short-lived and cleared after the callback.
- **C11:** `POST /api/auth/register` and `POST /api/auth/login` no longer exist (404).
- **C12:** `GET /api/auth/login?provider=google` redirects with the Google provider; without it, to the hosted page.
- **Rate limit:** `/api/auth/login` and `/api/auth/callback` are rate-limited by nginx.
- **Import (P2-E7):** a hash produced by our current `hashPassword` converts to the expected PHC string, and recomputing scrypt from the converted parts gives the same key; running the import twice creates each user once; a failed user is listed for a reset; documents keep their owner.
- **Rollback flag:** with the flag set to the custom path, the old login still works (one smoke test).
- **WorkOS down:** callback while the fake is unreachable → redirect to `/login.html?error=…`; existing sessions keep working (this is what makes P2-E5's factor conservative).

### 3.3 Opt-in and manual
- **`npm run test:workos`** (opt-in, skipped by `npm test`, needs the staging values in `.env`): localhost callback accepted; known-password user imported and logged in; code exchange works against real WorkOS.
- **Manual, by the architect:** Google sign-in end to end in staging; the Google linking check (P2-E7 b); logout ends the WorkOS session (the next "Sign in" asks for credentials again).

### 3.4 Not covered (stated up front)
- Google sign-in is never tested automatically.
- The fake can drift from WorkOS between opt-in runs.
- Production Google client, HTTPS and WorkOS events are outside 2e.

---

## 4. Sub-phase 2e-2: what will change (DRAFT, for approval before implementing)

### 4.1 Choices inside 2e-2 that need the architect's approval
| # | Question | Options | Recommendation |
|---|---|---|---|
| L1 | How the app talks to WorkOS | (a) plain `fetch` to the three WorkOS calls we use (build the authorize URL, exchange the code, build the logout URL); (b) the official `@workos-inc/node` SDK | **(a)**: no new dependency (P1 item 7A), the fake WorkOS is a plain HTTP server, and the opt-in test already calls the same endpoints. (b) gives maintained types and helpers, but a dependency for three calls, and it would need the fake to match the SDK's expectations. |
| L2 | Login page while the rollback flag exists | (a) the server serves one of two static pages by the flag: the new two-button `login.html`, or the current form kept as `login-legacy.html`; (b) one page that asks the server which mode is on (a new endpoint, a contract change) | **(a)**: no contract change; the legacy page is deleted with the flag. |
| L3 | Mapping a WorkOS user to our `users` row on the callback | (a) by `workos_user_id`; if none, by email **only when WorkOS reports `email_verified: true`**, then store the id; if none, create a new row; (b) by `workos_user_id` only (an unimported legacy user would get a second, empty account) | **(a)**: keeps an existing user's documents even if their import failed, and never attaches an account by an unverified email. |
| L4 | The address WorkOS sends the browser back to | (a) a new setting `PUBLIC_ORIGIN` (default `http://localhost:${HTTP_PORT}`), from which the callback and sign-out URIs are built; (b) taken from the request's `Host` header | **(a)**: a forged `Host` header cannot change where WorkOS sends the code. |

### 4.2 Files and components that change (assuming the recommendations)
- **`db/migrations/003_workos.sql`:** `users.workos_user_id` (text, unique, nullable); `users.password_hash` nullable; `sessions.workos_session_id` (text, nullable). Content only; the `schema` service is unchanged.
- **`server.js`:**
  - New setting `AUTH_PROVIDER` = `custom` | `workos`, **default `custom` in 2e-2** (the switch to `workos` is the 2e-3 cutover).
  - New settings `WORKOS_API_KEY`, `WORKOS_CLIENT_ID`, `WORKOS_API_URL` (default `https://api.workos.com`; the tests point it at the fake), `PUBLIC_ORIGIN`.
  - In `workos` mode: `GET /api/auth/login[?provider=google]` (C12) sets a 10-minute `HttpOnly; SameSite=Lax` state cookie and redirects to WorkOS; `GET /api/auth/callback` (C13) checks the state, exchanges the code, maps the user (L3), creates our session exactly as today, stores the WorkOS session id (the `sid` claim of the access token returned by the exchange), and redirects to `/index.html`; `POST /api/auth/register` and `POST /api/auth/login` return 404 (C11).
  - In `custom` mode: today's behaviour unchanged (P2-E12), and the two new routes return 404.
  - `POST /api/auth/logout` (C14): deletes our session and disconnects its sockets as today; returns `200 { logoutUrl }` when the session has a WorkOS session id, otherwise 204.
  - New metric: a latency histogram of WorkOS calls, by call (P2-E2). The login counter gets a `provider` label.
  - Unchanged: `requireUser`, the status order, the owner filter, Socket.IO handshake and `join`, the sweep, `/me`.
- **`public/login.html`:** "Sign in" and "Continue with Google" (links to `/api/auth/login`), plus a message for `?error=…`. The current form moves to **`public/login-legacy.html`** (L2).
- **`public/index.html` and `public/doc.html` logout:** on 200, go to `logoutUrl`; on 204, go to the login page as today.
- **`nginx/nginx.conf`:** the auth rate limit also covers `/api/auth/callback` (the map keeps `login` and `register` for the legacy path).
- **`docker-compose.yml`:** passes the new settings to the app replicas. **`.env.example`:** the new names with empty values (`AUTH_PROVIDER=custom`).
- **Tests:**
  - New `tests/helpers/fake-workos.js`, run as an extra service in the test stack only: implements authorize (redirects straight back with a code for a test user chosen in the request), code exchange, and the logout URL; it can be told to fail or to be unreachable.
  - `tests/helpers/http.js` logs in through the fake (AC8); AC1 to AC4 and the new tests from section 3; the NFR1 load test drives the callback against the fake.
  - The test stack runs with `AUTH_PROVIDER=workos`; one smoke test and AC1 check (1) run the legacy path.
- **`README.md`:** the sign-in text (no more "at least 8 characters"), the WorkOS settings, and the `npm run test:workos` opt-in test.

### 4.3 Not in 2e-2
The user import and the switch to `workos` by default (2e-3); open check (c) of P2-E11 (before 2e-3); P2-D5's table, the as-built diagram, summary and handoff (2e-4).

---

## 5. Sub-phase 2e-3 revised: backup, wipe, WorkOS only (DRAFT, for approval before implementing)

Decision: P2-E13 (approved 2026-11-16). It supersedes P2-E7, P2-E11, P2-E12 and open check (c).

### 5.1 Choices that need the architect's approval
| # | Question | Options | Recommendation |
|---|---|---|---|
| W1 | How the backup and the wipe run | (a) **a one-shot script** `scripts/wipe-data.sh`, run once by hand in the `backup` container (it has `pg_dump`, the database login and `BACKUP_DIR`): it writes `BACKUP_DIR/manual/collabdocs-pre-wipe-<time>.dump` (session rows excluded, as P2-S9 V4), checks the dump is readable (`pg_restore --list`) and only then runs one transaction `TRUNCATE documents, sessions, users`; (b) the wipe inside a migration (`004`), so it runs automatically on the next start | **(a)**: the wipe can never run without a fresh, checked backup, and it never runs by itself on another instance. (b) is fully automatic, but any instance that upgrades loses its data, and the backup depends on someone remembering to take it first. |
| W2 | Schema after the wipe (migration `004`) | (a) drop `users.password_hash` **and** make `users.workos_user_id NOT NULL`; L3 becomes: by WorkOS id, else a new row (an email already in use gives `account_conflict`); step 2 "attach by verified email" is removed, because no row without a WorkOS id can exist any more; (b) drop `password_hash` only, keep L3 as it is | **(a)**: every user row must belong to a WorkOS user; step 2 would be dead code. `NOT NULL` also stops `004` on a database that was not wiped (it fails on rows without a WorkOS id), so the order "wipe, then upgrade" is enforced. |
| W3 | The README deploy test (P1-NFR5) once WorkOS is required | (a) the test plays the "edit `.env`" step with fake WorkOS values and adds the test Compose file (fake WorkOS), as it already does for `POSTGRES_PASSWORD`; (b) a real WorkOS staging environment in the test (needs secrets, breaks the clean-checkout rule) | **(a)**: the README steps are still followed; the real WorkOS is covered by the opt-in `npm run test:workos`. |
| W4 | The opt-in staging test `tests/workos/staging.test.js` | (a) keep both checks, mark check P2-E7 (a) (hash import) as historical; (b) remove the hash-import check now | **(a)** until `scripts/workos-hash.js` is removed (the architect keeps it for now); the localhost check stays useful. |

### 5.2 Order of work (assuming the recommendations)
1. **Backup and wipe of the dev stack's data** with `scripts/wipe-data.sh` (W1), run by the agent on the architect's dev stack **only after the architect confirms in chat**, on the old code, before the upgrade. The test of the script runs on the test stack, never on the dev stack.
2. Migration `004` (W2).
3. Remove the legacy path and the flag from code, pages, Compose, nginx, `.env.example`.
4. Tests and README.
5. Full suite; mutation checks on AC1 check (3) and the wipe script.

### 5.3 Files it touches
**New**
- `scripts/wipe-data.sh`: pre-wipe `pg_dump` to `BACKUP_DIR/manual/`, dump check, one-transaction `TRUNCATE documents, sessions, users`.
- `db/migrations/004_workos_only.sql`: `DROP COLUMN users.password_hash`; `users.workos_user_id SET NOT NULL` (W2).
- `tests/stack/wipe.test.js`: the script makes a readable dump that contains the old rows, then the three tables are empty while `schema_migrations` and the table definitions remain; a restore of that dump brings the rows back.

**Changed**
- `server.js`: remove `AUTH_PROVIDER`, the legacy routes, scrypt (`hashPassword`, `verifyPassword`, the dummy hash), `credentials()`, the `/login.html` page switch; WorkOS keys always required at start; L3 without step 2 (W2); login metric `provider` label stays (always `workos`).
- `docker-compose.yml`: no `AUTH_PROVIDER`; `WORKOS_API_KEY` and `WORKOS_CLIENT_ID` required (Compose refuses to start without them, like `POSTGRES_PASSWORD`); the `backup` service also mounts `scripts/wipe-data.sh`.
- `.env.example`: no `AUTH_PROVIDER`; the WorkOS values explained as required.
- `nginx/nginx.conf`: the auth rate limit covers `login` and `callback` only (no `register`).
- `public/login.html`: comment only (no more mode switch).
- `README.md`: deploy section requires the WorkOS setup first; the sign-in section loses the custom mode; a "Wipe data" runbook for `wipe-data.sh`.
- `tests/helpers/http.js`: remove the legacy fallback (`authMode`, `POST /api/auth/register` path); `register()` always signs in through the fake WorkOS.
- `tests/helpers/compose.js`: `workosFakeEnv` no longer sets `AUTH_PROVIDER`.
- `tests/api/auth.test.js`: L3 tests follow W2 (no attach by email); C11 stays.
- `tests/api/ui-login.test.js`: remove the `login-legacy.html` cases.
- `tests/stack/auth.test.js`: AC1 checks (2) and (3): no password column, no password material, WorkOS id on every row.
- `tests/stack/deploy.test.js`: W3 (fake WorkOS values in the `.env` step, test Compose file).
- `tests/workos/staging.test.js`: W4 comment marking the hash-import check as historical.
- `architecture-decisions.md`: results, the W1-W4 choices once approved, AC1 checks; `phase2e-plan.md`: status.

**Deleted**
- `public/login-legacy.html`
- `tests/stack/auth-legacy.test.js`

**Not touched:** `scripts/workos-hash.js` (kept, architect's instruction), `tests/workos/linking-check.js`, monitoring files, Socket.IO and document routes.

### 5.4 Test plan changes for AC1
| Check | Before 2e-3 | After 2e-3 |
|---|---|---|
| (1) salted hashes on the legacy path | `stack/auth-legacy.test.js` | **removed** with the legacy path |
| (2) no password material for WorkOS users | `stack/auth.test.js` | kept |
| (3) no hash left in any user row | planned for "one release later" | **now:** `stack/auth.test.js` asserts `users` has no `password_hash` column and every row has a WorkOS id |
| Registration, login, logout, revocation | `api/auth.test.js` | unchanged (WorkOS path) |

---

## 6. Sub-phase 2e-4: verification and documentation (DRAFT, for approval before implementing)

### 6.1 Choices that need the architect's approval
| # | Question | Options | Recommendation |
|---|---|---|---|
| F1 | P2-D5's SLA table (read by the AC9 test) | (a) the P2-E5 rows become the "Chosen" rows (WorkOS + Socket.IO: 99.75% soft, 99.65% strict); the custom-auth rows stay, renamed "Before 2e (not chosen any more)"; the conclusion quotes 99.75% against B2C 99.5%; (b) replace the table with the P2-E5 rows only | **(a)**: the AC9 test checks the new conclusion, and the table still shows what moving auth out of the process cost (99.85% to 99.75%). |
| F2 | What the as-built diagram shows for 2e | (a) section 6.2 below: WorkOS and Google as an external identity layer; `wipe-data.sh` as a one-off operation; the fake WorkOS and the test DNS fix not shown (test stacks only); (b) the same without `wipe-data.sh` | **(a)**: the wipe script is part of the deployable system (mounted in the `backup` service). |
| F3 | Runbook for the P2-E8 open risk (a user deleted or a session revoked in the WorkOS dashboard) | (a) a README section "Removing a user": delete the user in WorkOS, then run documented SQL in the `db` container (delete the user's documents, then the user; sessions go with it), which also closes open sockets within the 60 s sweep; (b) a script `scripts/remove-user.sh <email>` with a test | **(a)** for now: rare (B2C, only we manage WorkOS users); (b) when it happens more than rarely. |
| F4 | Commit structure (when you say so) | (a) one commit "Phase 2e: WorkOS identity" with every 2e file; (b) four commits, one per sub-phase (needs splitting files that changed in several sub-phases) | **(a)**: the sub-phases were not committed separately and several files changed in all of them. |

### 6.2 Draft as-built diagram (replaces the cumulative diagram at the top of `architecture-decisions.md` after approval)
Legend: blue Phase 0, green Phase 1, orange new in Phase 2 (2a-2d), orange dashed changed in Phase 2 (2a-2d); **purple new in 2e, purple dashed changed in 2e**.

```mermaid
flowchart TB
  user([User])
  operator([Operator])

  subgraph PRES["Presentation layer: browser"]
    login["login.html<br/>Sign in or create an account<br/>Continue with Google<br/>error reasons from the callback"]
    idx["index.html<br/>own documents list + create<br/>log out: go to logoutUrl"]
    doc["doc.html<br/>textarea editor, 1 s autosave<br/>409 banner, draft on every input<br/>Socket.IO client, rules R1-R6<br/>503: quiet retrying status"]
  end

  subgraph EXT["External identity (SaaS, HTTPS)"]
    workos["WorkOS AuthKit<br/>hosted sign-in and sign-up page<br/>users, passwords, WorkOS session"]
    google["Google OAuth<br/>staging: WorkOS shared credentials"]
  end

  subgraph EDGE["Edge layer: Docker Compose, one host"]
    nginx["nginx 1.27<br/>reverse proxy, host HTTP_PORT to :80<br/>passive failover, retry error/timeout<br/>/socket.io/ WebSocket upgrade<br/>rate limit: /api/auth/login, /callback<br/>/metrics/prometheus: 404"]
  end

  subgraph APP["Application layer: 2 stateless replicas, Node 22"]
    app1["app1<br/>Express 4: REST API + static files<br/>WorkOS login redirect + callback, own session cookie<br/>owner filter on every document route<br/>Socket.IO: room per document, 60 s session sweep<br/>/healthz, /metrics, /metrics/prometheus"]
    app2["app2<br/>same image as app1"]
  end

  subgraph DATA["Data layer"]
    pg[("PostgreSQL 16<br/>documents + owner_id, version<br/>users + workos_user_id, no passwords<br/>sessions + workos_session_id<br/>named volume pgdata")]
    redis[("Redis 7<br/>pub/sub only, no persistence<br/>soft dependency")]
  end

  subgraph OPS["Operations"]
    schema["schema (one-shot)<br/>numbered SQL migrations 001-004<br/>advisory lock"]
    backup["backup<br/>hourly pg_dump, no session rows<br/>24 hourly + 7 daily"]
    wipe["wipe-data.sh (one-off, by hand)<br/>checked dump, then empty<br/>users, sessions, documents"]
    dumps[/"BACKUP_DIR<br/>host bind mount<br/>hourly, daily, manual"/]
    prom["Prometheus<br/>scrape every 15 s<br/>HighErrorRate, ReplicaDown,<br/>RealtimeFanoutDegraded"]
    am["Alertmanager<br/>no notification channel"]
    graf["Grafana<br/>read-only, provisioned dashboard"]
  end

  user --> login
  user --> idx
  user --> doc
  login -- "HTTP: GET /api/auth/login (302 to WorkOS)<br/>GET /api/auth/callback (sets session cookie)" --> nginx
  user -- "HTTPS: hosted sign-in (browser redirect)" --> workos
  workos -- "OAuth 2.0 redirect" --> google
  idx -- "HTTP + cookie: GET/POST /api/docs<br/>POST /api/auth/logout" --> nginx
  doc -- "HTTP + cookie: GET/PUT /api/docs/:id<br/>PUT requires version, 409 on conflict" --> nginx
  doc -- "WebSocket + cookie: join, edit deltas, saved" --> nginx
  nginx -- "HTTP and WebSocket, load-balanced" --> app1
  nginx -- "HTTP and WebSocket, load-balanced" --> app2
  app1 -- "HTTPS API: code exchange" --> workos
  app2 -- "HTTPS API: code exchange" --> workos
  app1 -- "SQL via pg pool" --> pg
  app2 -- "SQL via pg pool" --> pg
  app1 -- "pub/sub per document room" --> redis
  app2 -- "pub/sub per document room" --> redis
  schema -- "SQL DDL at start" --> pg
  backup -- "pg_dump" --> pg
  backup -- "writes dump files" --> dumps
  wipe -- "pg_dump, then TRUNCATE" --> pg
  wipe -- "writes manual dump" --> dumps
  operator -- "runs once" --> wipe
  prom -- "HTTP scrape /metrics/prometheus<br/>internal network" --> app1
  prom -- "HTTP scrape /metrics/prometheus<br/>internal network" --> app2
  prom -- "firing alerts" --> am
  graf -- "PromQL" --> prom
  operator -- "browser, 127.0.0.1 only" --> graf
  operator -- "browser, 127.0.0.1 only" --> am

  classDef p0 fill:#e8f0fe,stroke:#4a6fa5,color:#000
  classDef p1 fill:#e6f4ea,stroke:#3b7d4f,color:#000
  classDef p2 fill:#fde8d7,stroke:#c0612b,color:#000
  classDef p1chg fill:#e6f4ea,stroke:#c0612b,stroke-width:3px,stroke-dasharray:6 3,color:#000
  classDef p0chg fill:#e8f0fe,stroke:#c0612b,stroke-width:3px,stroke-dasharray:6 3,color:#000
  classDef p2e fill:#efe4fb,stroke:#6b3fa0,color:#000
  classDef p1e fill:#e6f4ea,stroke:#6b3fa0,stroke-width:3px,stroke-dasharray:6 3,color:#000
  classDef p2ee fill:#fde8d7,stroke:#6b3fa0,stroke-width:3px,stroke-dasharray:6 3,color:#000
  classDef p0e fill:#e8f0fe,stroke:#6b3fa0,stroke-width:3px,stroke-dasharray:6 3,color:#000
  class redis,prom,am,graf,operator p2
  class workos,google,wipe p2e
  class login p2ee
  class nginx,app1,app2,pg,schema,backup,dumps p1e
  class idx p0e
  class doc p0chg
```

Fill = the phase that built the component; a **purple dashed border** = changed in 2e (the Phase 2 orange dashed border is kept only where 2e did not change the component again: `doc.html`). Changed in 2e: `login.html` (two links, error reasons), `index.html` (logout follows `logoutUrl`), nginx (rate-limited paths), app1/app2 (WorkOS redirect and callback; no passwords), Postgres (migrations 003-004), `schema` (004), `backup` (mounts `wipe-data.sh`), `BACKUP_DIR` (`manual/`). New in 2e: WorkOS, Google, `wipe-data.sh`. Differences from the 2e target diagram: no user import (P2-E13); `wipe-data.sh` instead.

### 6.3 Work items (assuming the recommendations)
1. **Documents** (`architecture-decisions.md`, written out in full when changed):
   - The as-built diagram (6.2) at the top, with legend and the differences from the 2e target (no import script; `wipe-data.sh` instead, P2-E13; the rollback flag is gone).
   - P2-D5 table per F1; P2-D2 marked superseded (provider and hashing by P2-E1/P2-E13; credential form kept).
   - Phase 2 requirements table: NFR1 as redefined (P2-E2); contract table: C5-C7 pointer to C11-C14 (P2-E9).
   - Phase 2 status: complete including 2e; summary table complete.
2. **`phase2-summary.md` and `phase2-handoff.md`** (the input for Phase 3) updated for 2e: decisions P2-E1 to P2-E13 and P2-S10 to P2-S12, contracts C11-C14, what is proven vs assumed, known gaps (below), what Phase 3 must keep stable (now including the WorkOS callback contract and `PUBLIC_ORIGIN`).
3. **README**: "Removing a user" runbook (F3).
4. **Final verification**: full suite on the working tree (`DEPLOY_SOURCE=worktree npm test`); the opt-in `npm run test:workos` against staging; after the commit you authorize, the clone-mode deploy and clean-checkout tests (they read the committed state), with results reported to you as in 2d.
5. **Manual check by you on the dev stack**: a fresh Google sign-in and a fresh email sign-in after the wipe (new accounts), create a document, log out.

### 6.4 Known gaps to carry into the summary
- No TLS (go-live gate, P2-E4); our own Google OAuth client before go-live (P2-E6).
- **Open risk P2-E8:** WorkOS-side deletions or revocations reach our sessions only by the manual runbook (up to 7 days of access otherwise).
- Login depends on WorkOS (an outage blocks new logins; sessions keep working); deploying from the README needs a WorkOS environment.
- The fake WorkOS can drift from the real API between opt-in runs; Google sign-in is never tested automatically.
- `scripts/workos-hash.js` and the historical hash-import staging check are kept until you decide.
- The staging API key was printed once in this session's tool output (rotation recommended; your action).
- Test stacks override Prometheus's DNS search domain (host resolver issue on this machine); real deployments are unchanged.
