# CollabDocs

A collaborative document editor, built in phases. This README covers the Phase 1 platform (nginx in front of two stateless app replicas, backed by PostgreSQL on a named Docker volume) and, from Phase 2, accounts, per-user documents and live updates between open editors (Socket.IO, with Redis between the replicas).

## Prerequisites

- Docker with the Docker Compose plugin (v2 or later)
- git

Tested on Linux with Docker Engine and Compose v2 (v5.7 here). macOS and Windows/WSL are not tested; the `id -u` / `id -g` step and the `./backups` bind-mount ownership assume Linux.

## Deploy

First set up WorkOS, the sign-in service (see "Sign-in through WorkOS" below, step 1): CollabDocs has no login of its own, and the stack does not start without the two WorkOS values.

<!-- deploy:start -->
```bash
# Replace <REPO_URL> and <BRANCH> (the branch you were given; CollabDoc today).
git clone --branch <BRANCH> <REPO_URL> collabdocs-repo
cd collabdocs-repo/projects/CollabDocs
cp .env.example .env
printf 'BACKUP_UID=%s\nBACKUP_GID=%s\n' "$(id -u)" "$(id -g)" >> .env
mkdir -p backups
# Now edit .env: set POSTGRES_PASSWORD (letters and digits only), WORKOS_API_KEY and WORKOS_CLIENT_ID. Compose refuses to start while any is empty.
docker compose up -d --build --wait
```
<!-- deploy:end -->

Then open <http://localhost:3000> (the port is `HTTP_PORT` in `.env`). You are sent to the sign-in page: "Sign in or create an account" (email and password, on WorkOS's page) or "Continue with Google". Each user sees only their own documents.

Before the last command, edit `.env` and set your own `POSTGRES_PASSWORD` (letters and digits only) and the two WorkOS values; `.env.example` leaves them empty on purpose, and `docker compose up` stops with "set POSTGRES_PASSWORD in .env" (or the WorkOS equivalent) until you do. If you paste the whole block at once, it stops at that point: edit `.env`, then run the last command again.

**Another stack on the same machine.** The stack is named after the directory it runs from (`collabdocs`) and listens on `HTTP_PORT` (default 3000). If another CollabDocs stack runs on this machine, starting this one would recreate its containers and fail on the port. Before the first start, set a distinct `COMPOSE_PROJECT_NAME` and `HTTP_PORT` in `.env`.

The two extra lines make the backup service run as you (`BACKUP_UID` and `BACKUP_GID` from `id -u` and `id -g`; 1000 is only a default) and create the dump directory yourself (see Backups). The start command returns when the database, Redis, the schema step, both app replicas, nginx and the monitoring services (Prometheus, Alertmanager, Grafana) are healthy.

## Operate

| Task | Command |
|---|---|
| Status | `docker compose ps -a` |
| Logs | `docker compose logs -f app1 app2 nginx` |
| Stop, keep data | `docker compose down` |
| Start again | `docker compose up -d --wait` |
| Delete all data | `docker compose down -v` (this removes the database volume) |

Data lives in the `pgdata` Docker volume, so it survives `down`, `up` and rebuilding any container.

### Reaching one replica

nginx balances normal traffic over `app1` and `app2`. To talk to one replica directly:

```
http://localhost:3000/_replica/app1/api/docs
http://localhost:3000/_replica/app2/api/docs
```

`/_replica/appN/healthz` and `/_replica/appN/metrics` are routed the same way (see Health and metrics below).

### Accounts and sessions (Phase 2)

- Every `/api/docs` request needs the session cookie `sid`, which the WorkOS sign-in sets (see below). Without it the answer is `401 {"error":"Authentication required"}`. If the database cannot be reached to check the session, the answer is `503 {"error":"Storage unavailable"}`, not 401.
- `POST /api/auth/logout` ends the session on the server and answers `200 {"logoutUrl"}`, the WorkOS address the browser goes to next so the WorkOS session ends too (`204` when there is no WorkOS session to end); `GET /api/auth/me` returns the signed-in user.
- Another user's document answers `404`, exactly like a document that does not exist. `DELETE /api/docs/:id` deletes your own document (`204`).
- Sessions last 7 days and are stored in Postgres, so they work on both replicas and survive restarts.
- nginx limits `login`, `register` and `callback` under `/api/auth/` to 10 requests per second per client address (bursts of 50); beyond that it answers `429`.
- **No TLS:** the stack serves plain HTTP, so cookies and passwords travel unencrypted. Run it only on a trusted machine or network until TLS is added (a recorded known gap). Set `COOKIE_SECURE=1` for the app services once it is served over HTTPS.

Example with `curl`:

```
curl -c jar -H 'Content-Type: application/json' -d '{"email":"me@example.com","password":"a long password"}' http://localhost:3000/api/auth/register
curl -b jar http://localhost:3000/api/docs
```

### Sign-in through WorkOS (Phase 2e)

WorkOS AuthKit handles sign-in and sign-up (email/password and Google); it is the only login. WorkOS only proves who the user is; the app then creates its own session as above.

1. In the WorkOS dashboard (Staging environment): enable email + password and Google; under the application's Redirects, add `http://localhost:3000/api/auth/callback` (default redirect URI), the sign-in endpoint `http://localhost:3000/api/auth/login` and the sign-out URI `http://localhost:3000/login.html` (use your `HTTP_PORT`).
2. In `.env` set `WORKOS_API_KEY` and `WORKOS_CLIENT_ID` (staging values, from the dashboard). Keep them only in `.env`, which git ignores. If users open the app at another address than `http://localhost:<HTTP_PORT>`, set `PUBLIC_ORIGIN` to it.

- `GET /api/auth/login[?provider=google]` sends the browser to WorkOS; WorkOS returns it to `GET /api/auth/callback`, which sets the `sid` cookie and goes back to the page the user came from. A failed sign-in returns to `/login.html?error=<reason>`. `POST /api/auth/register` and `POST /api/auth/login` do not exist.
- The app stores no passwords. The password rules are WorkOS's (set in its dashboard).
- Production needs HTTPS and your own Google OAuth client first (see `docs/architecture-decisions.md`, P2-E4 and P2-E6).

### Removing a user (P2-E8 open risk)

The app does not hear about users deleted, or sessions revoked, in the WorkOS dashboard: such a user keeps access through their CollabDocs session for up to 7 days. To remove a user completely:

1. Delete the user in the WorkOS dashboard (Users), so they cannot sign in again.
2. Remove them from CollabDocs; this deletes their documents and sessions (documents first, because each document needs its owner). **Collaborators lose those documents too:** a document goes with its owner, including its access list and revision history. The user's own grants on other people's documents are removed with the user row, and revisions they saved stay, without an author (Phase 4). Replace the email:

```
docker compose exec -T db sh -c 'psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -v ON_ERROR_STOP=1 -v email="person@example.com"' <<'SQL'
BEGIN;
DELETE FROM documents WHERE owner_id = (SELECT id FROM users WHERE email = lower(:'email'));
DELETE FROM users WHERE email = lower(:'email');
COMMIT;
SQL
```

The user's sessions are deleted with the user row; their open editor tabs lose the live connection within the 60 s session sweep. To end only their sessions (for example after a revocation in WorkOS) and keep the account, run `DELETE FROM sessions WHERE user_id = (SELECT id FROM users WHERE email = lower(:'email'));` instead. This step is manual and has no automated test.

### Wipe data (one-off, P2-E13)

`scripts/wipe-data.sh` deletes every user, session and document (with its grants and revisions), after a backup. Run it with the stack's database up:

```
docker compose run --rm --no-deps backup sh /scripts/wipe-data.sh --yes
```

It first writes `BACKUP_DIR/manual/collabdocs-pre-wipe-<time>.dump` (session rows excluded) and checks that the dump is readable; only then it empties the three tables in one transaction. The schema and the applied migrations stay. Without `--yes` it does nothing. The `manual/` folder is never pruned. Restore as described under "Restore", with that file.

### Live updates (Phase 2)

- An open document receives the edits made in your other tabs or devices within a fraction of a second, without a reload. Saving is unchanged: autosave about 1 s after typing stops, and the version check (`409`) decides when two tabs saved different text.
- If two tabs edit at the same time, each keeps its own text and shows "Edited in another tab; checked on save"; the first save wins and the other tab gets the usual conflict banner. Unsaved text is always kept in the browser as a draft.
- If saving fails because storage is unavailable (`503`), the page shows "Storage unavailable, retrying" and retries by itself.
- The channel is Socket.IO over WebSocket at `/socket.io/` (and `/_replica/appN/socket.io/`). It needs the session cookie and a same-origin page; logout closes the session's sockets, and every 60 s each replica also closes sockets whose session was deleted or expired (`SESSION_SWEEP_MS`).
- **Redis** (`redis` service, pub/sub only, no data stored) carries live updates between `app1` and `app2`. If Redis is down or hangs, tabs connected to the same replica still update each other, saving and everything else keep working, and the replicas log `cross-replica real-time degraded`; tabs on different replicas see each other's text again after their next save or reload. The apps do not wait for Redis at start.

### Health and metrics

| What | How |
|---|---|
| Is the system healthy? | `curl -i http://localhost:3000/healthz` returns `200 {"status":"ok","instance":"app1"}`, or `503 {"status":"unavailable",...}` when that replica cannot reach the database (checked with `SELECT 1`, 1 s timeout). Through nginx this reaches one of the two replicas. |
| Check one replica | `curl http://localhost:3000/_replica/app1/healthz` and `.../_replica/app2/healthz` |
| Docker's view | `docker compose ps -a` shows `healthy` or `unhealthy` per service (it uses `/healthz`). Docker only reports this; it never restarts a container because it is unhealthy. |
| Numbers | `curl http://localhost:3000/_replica/app1/metrics` returns, per replica, `requests.total`, `requests.errors` (responses with status 500 or above), and the overall p95 latency in ms over the last 1,000 requests. `/healthz` and `/metrics` calls are not counted. Counters reset when the replica restarts. Add the two replicas together by hand. |
| Database connections | Each replica holds a pool of up to 20 Postgres connections. Keep `replicas x 20 + about 10 (backup, migrations, psql) <= max_connections` (Postgres default 100, so up to 4 replicas). `db_pool_waiting` on `/metrics/prometheus` counts requests waiting for a connection; above zero for more than short bursts, the pool is too small (P4-D7b). |
| Logs | `docker compose logs app1 app2`: one JSON object per line with `ts`, `level`, `instance`, `method`, `path`, `status` and `durationMs` for each request, plus startup, shutdown and storage-error lines. |

### Monitoring (Phase 2)

Prometheus scrapes both replicas every 15 s on the internal network (`/metrics/prometheus`; nginx answers 404 for that path), keeps 15 days of history, and sends alerts to Alertmanager. Grafana shows them. The three UIs listen on `127.0.0.1` only:

| UI | Address | What to look at |
|---|---|---|
| Grafana | <http://localhost:3001> (`GRAFANA_PORT`) | The **CollabDocs** dashboard opens by default: 5xx share, requests and errors by route and status, p95 latency by route, replicas up, login latency, sockets and Redis pub/sub errors, active alerts. Read-only: no login, nothing can be edited in the UI (dashboards live in `monitoring/grafana`). |
| Prometheus | <http://localhost:9090> (`PROMETHEUS_PORT`) | *Alerts* for the rule states; *Graph* for queries such as `sum by (route, status) (rate(http_requests_total{status=~"5.."}[5m]))`. |
| Alertmanager | <http://localhost:9093> (`ALERTMANAGER_PORT`) | The firing alerts. There is no email or chat notification yet: look here or on the dashboard. |

Alert rules (`monitoring/rules.yml`, unit tests in `monitoring/rules.test.yml`):

| Alert | Fires when | Typical cause |
|---|---|---|
| `HighErrorRate` | 1% or more of the requests of both replicas got a 5xx over the last minute, for 1 minute (about 2.5 minutes after the errors start) | PostgreSQL down (requests answer 503) |
| `ReplicaDown` | Prometheus cannot scrape a replica (within about 30 s) | A replica stopped, crashed or hung |
| `RealtimeFanoutDegraded` | Redis pub/sub errors on a replica for over a minute | Redis down or hung: tabs on different replicas stop seeing each other live |

To run the rule tests by hand: `docker run --rm -v "$PWD/monitoring:/w:ro" -w /w --entrypoint promtool prom/prometheus:v3.1.0 test rules rules.test.yml`.

Not monitored yet: tracing, error grouping with stack traces, 502/504 answers made by nginx itself (partly covered by `ReplicaDown`), and the backup service's health (still `docker compose ps`).

## Backups

A `backup` service runs `pg_dump -Fc` once at start and then every hour (`BACKUP_INTERVAL_SECONDS`, default 3600). Dumps go to `BACKUP_DIR` on the host (default `./backups`):

```
backups/hourly/collabdocs-<UTC timestamp>.dump   the 24 newest are kept
backups/daily/collabdocs-<UTC date>.dump         the first dump of each UTC day; the 7 newest are kept
```

A dump is written under a `.tmp-` name and renamed when complete, so a partial dump never looks valid.

**Sessions are not backed up.** The dumps contain the `sessions` table without its rows (`--exclude-table-data=sessions`). After a restore every user has to sign in again, and a copied dump keeps no session alive.

**Directory ownership.** The backup container runs as `BACKUP_UID:BACKUP_GID` so the dumps belong to you. Set both in `.env` from `id -u` and `id -g`; 1000 is only a default, and the deploy block above appends your values. Create `BACKUP_DIR` yourself before the first start (`mkdir -p backups`) and make sure that user can write to it. If the directory does not exist, Docker creates it owned by root, and the same happens if you create it as root: the backup container cannot write to it. It then keeps running, logs `cannot create backup directories` (plus `Permission denied` lines from `mkdir`) and retries every interval, and after about 60 seconds it shows `unhealthy`, so `docker compose up --wait` exits with an error. To fix it, `chown` the directory (this needs root rights, for example `sudo`) to `BACKUP_UID:BACKUP_GID` and run `docker compose restart backup`.

**Is it working?** `docker compose ps -a` shows the `backup` service `healthy` while the newest hourly dump is younger than twice the interval, and `unhealthy` otherwise (Docker only reports this, it restarts nothing). `docker compose logs backup` shows one JSON line per dump or failure. A failed dump is logged and retried at the next interval.

> **Warning: copy the dumps off the host.** The dumps live on the same machine as the database. If the host or its disk is lost, dumps that exist only there are lost with it, and host-loss recovery is then impossible. Phase 1 does not copy them automatically. Regularly copy `BACKUP_DIR` to another machine or storage (for example `rsync` or `scp`), or point `BACKUP_DIR` at another disk or a network share.

### Restore (for example on a new host)

1. Deploy as above on the new host, but start only the database, then create the empty tables:
   `docker compose up -d --wait db` and then `docker compose run --rm schema`. (Do not use `up --wait db schema`: `schema` runs once and exits, and `--wait` reports that exit as a failure.)
2. Put the dump you want in a directory on the new host, for example `backups/hourly/collabdocs-20260101T120000Z.dump`.
3. Restore it into the `collabdocs` database (drops and recreates the tables from the dump):
   ```bash
   docker compose exec -T db pg_restore -U collabdocs -d collabdocs --clean --if-exists --no-owner < backups/hourly/collabdocs-20260101T120000Z.dump
   ```
   (Use your `POSTGRES_USER` and `POSTGRES_DB` if you changed them.)
4. Start everything: `docker compose up -d --wait`.

Data written after the chosen dump is lost (at most one interval, if the newest dump was copied off the host). Restoring takes longer than 60 seconds, so this path does not meet NFR3; it is an accepted gap. The `docker compose exec` form needs the dump on the host side only, so no file has to be copied into a container.

## Tests

`npm run test:unit` runs the unit tests with no infrastructure (no Docker, database or network beyond 127.0.0.1 inside the test process), in about a second: the middleware pipeline, the route and real-time handlers on in-memory implementations (`tests/fakes/`), the shared contract files (`tests/contract/`) on those implementations, the metrics text, the WorkOS adapter with an injected `fetch`, an import scan (each library imported only in its file under `src/infrastructure/adapters/`; it reads literal `require('name')` and `fetch(` only, so a dynamic `import()` or a `require` with a variable name is not detected), a check that `public/` holds nothing at a route path, and a guard that the Phase 1 and Phase 2 tests are unchanged since commit `296990d` (it needs the git history).

`npm test` first runs `npm run test:unit` and stops before any stack starts if it fails or takes more than 30 s. It then checks the SLA computation in `docs/architecture-decisions.md` (`tests/docs`, no stack needed; also `npm run test:docs`). It then starts an isolated stack (project `collabdocs-test`, port 3180) in WorkOS mode against a fake WorkOS (`tests/helpers/fake-workos.js`, no keys needed), runs the API tests through nginx, the load test on its own stack (login latency at 6 logins/s, then 100 and 400 writes/s), then the stack tests (backup, persistence, failover, health, real-time, monitoring, deploy, and the contract run: the same contract files as the unit tests, against the real Postgres adapter and against the real WorkOS adapter with the fake WorkOS, inside the app image on the stack's network), and removes the stack. It needs Docker and, for the deploy test, network access for image pulls. The deploy test clones the committed repository, so it only passes once the files are committed (set `DEPLOY_SOURCE=worktree` to test an uncommitted working tree).

`npm run test:workos` is an opt-in test against a real WorkOS staging environment (it reads `WORKOS_API_KEY` and `WORKOS_CLIENT_ID` from `.env` and skips itself without them). `npm test` never calls the real WorkOS.

## Known gaps

- The host, nginx and PostgreSQL are single points of failure.
- A replica whose process crashes is restarted by Docker automatically (about 1 s). A replica that is stopped or killed by an operator (`docker stop`, `docker kill`, `docker compose stop`) is not restarted: Docker treats that as intentional.
- A replica that hangs is routed around by nginx but is not restarted automatically; an operator has to restart it. The first request that reaches a hung replica waits the 5 s proxy timeout and is then retried on the other replica (`GET` and `PUT`). A `POST` (document creation) is deliberately not retried: if the first attempt had already been applied, a retry would create a duplicate document. So that one request can return `504`, and the client can simply create the document again.
- nginx looks up the addresses of `app1` and `app2` only when it starts. Compose restarts nginx automatically whenever it recreates a replica. If a replica comes back with a different address by another route (for example a Docker restart-policy restart after both replicas went down), run `docker compose restart nginx`.
- Live updates: Redis is a single node without persistence. While it is down, tabs on different replicas do not see each other's live edits (saves still work). After a Redis hang (not a stop), edits sent during the hang can arrive late; the page applies an edit only on top of the exact text it was made from, so a late edit never overwrites text.
- Monitoring runs on the same host it watches: if the host goes down, so do Prometheus, Alertmanager and Grafana, and nobody is notified. Alerts are not sent anywhere yet (no email or chat).
- Host-loss recovery takes longer than 60 seconds, and works only if the dumps were copied off the host (see Backups). Anything written after the last dump is lost.
