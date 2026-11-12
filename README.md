# CollabDocs

A collaborative document editor, built in phases. This README covers the Phase 1 platform (nginx in front of two stateless app replicas, backed by PostgreSQL on a named Docker volume) and, from Phase 2, accounts and per-user documents.

## Prerequisites

- Docker with the Docker Compose plugin (v2 or later)
- git

Tested on Linux with Docker Engine and Compose v2 (v5.7 here). macOS and Windows/WSL are not tested; the `id -u` / `id -g` step and the `./backups` bind-mount ownership assume Linux.

## Deploy

<!-- deploy:start -->
```bash
# Replace <REPO_URL> and <BRANCH> (the branch you were given; CollabDoc today).
git clone --branch <BRANCH> <REPO_URL> collabdocs-repo
cd collabdocs-repo/projects/CollabDocs
cp .env.example .env
printf 'BACKUP_UID=%s\nBACKUP_GID=%s\n' "$(id -u)" "$(id -g)" >> .env
mkdir -p backups
# Now edit .env and set POSTGRES_PASSWORD (letters and digits only). Compose refuses to start while it is empty.
docker compose up -d --build --wait
```
<!-- deploy:end -->

Then open <http://localhost:3000> (the port is `HTTP_PORT` in `.env`). You are sent to the sign-in page: create an account there (email and a password of at least 8 characters). Each user sees only their own documents.

Before the last command, edit `.env` and set your own `POSTGRES_PASSWORD` (letters and digits only); `.env.example` leaves it empty on purpose, and `docker compose up` stops with "set POSTGRES_PASSWORD in .env" until you do. If you paste the whole block at once, it stops at that point: edit `.env`, then run the last command again.

**Another stack on the same machine.** The stack is named after the directory it runs from (`collabdocs`) and listens on `HTTP_PORT` (default 3000). If another CollabDocs stack runs on this machine, starting this one would recreate its containers and fail on the port. Before the first start, set a distinct `COMPOSE_PROJECT_NAME` and `HTTP_PORT` in `.env`.

The two extra lines make the backup service run as you (`BACKUP_UID` and `BACKUP_GID` from `id -u` and `id -g`; 1000 is only a default) and create the dump directory yourself (see Backups). The start command returns when the database, the schema step, both app replicas and nginx are healthy.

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

- Every `/api/docs` request needs the session cookie `sid` that `POST /api/auth/register` or `POST /api/auth/login` sets (`{ "email", "password" }` as JSON). Without it the answer is `401 {"error":"Authentication required"}`. If the database cannot be reached to check the session, the answer is `503 {"error":"Storage unavailable"}`, not 401.
- `POST /api/auth/logout` ends the session on the server; `GET /api/auth/me` returns the signed-in user.
- Another user's document answers `404`, exactly like a document that does not exist. `DELETE /api/docs/:id` deletes your own document (`204`).
- Sessions last 7 days and are stored in Postgres, so they work on both replicas and survive restarts.
- nginx limits `login` and `register` to 10 requests per second per client address (bursts of 50); beyond that it answers `429`.
- **No TLS:** the stack serves plain HTTP, so cookies and passwords travel unencrypted. Run it only on a trusted machine or network until TLS is added (a recorded known gap). Set `COOKIE_SECURE=1` for the app services once it is served over HTTPS.

Example with `curl`:

```
curl -c jar -H 'Content-Type: application/json' -d '{"email":"me@example.com","password":"a long password"}' http://localhost:3000/api/auth/register
curl -b jar http://localhost:3000/api/docs
```

### Health and metrics

| What | How |
|---|---|
| Is the system healthy? | `curl -i http://localhost:3000/healthz` returns `200 {"status":"ok","instance":"app1"}`, or `503 {"status":"unavailable",...}` when that replica cannot reach the database (checked with `SELECT 1`, 1 s timeout). Through nginx this reaches one of the two replicas. |
| Check one replica | `curl http://localhost:3000/_replica/app1/healthz` and `.../_replica/app2/healthz` |
| Docker's view | `docker compose ps -a` shows `healthy` or `unhealthy` per service (it uses `/healthz`). Docker only reports this; it never restarts a container because it is unhealthy. |
| Numbers | `curl http://localhost:3000/_replica/app1/metrics` returns, per replica, `requests.total`, `requests.errors` (responses with status 500 or above), and the overall p95 latency in ms over the last 1,000 requests. `/healthz` and `/metrics` calls are not counted. Counters reset when the replica restarts. Add the two replicas together by hand. |
| Logs | `docker compose logs app1 app2`: one JSON object per line with `ts`, `level`, `instance`, `method`, `path`, `status` and `durationMs` for each request, plus startup, shutdown and storage-error lines. |

Not in Phase 1: history, dashboards, alerting, tracing and third-party monitoring (Phase 2).

## Backups

A `backup` service runs `pg_dump -Fc` once at start and then every hour (`BACKUP_INTERVAL_SECONDS`, default 3600). Dumps go to `BACKUP_DIR` on the host (default `./backups`):

```
backups/hourly/collabdocs-<UTC timestamp>.dump   the 24 newest are kept
backups/daily/collabdocs-<UTC date>.dump         the first dump of each UTC day; the 7 newest are kept
```

A dump is written under a `.tmp-` name and renamed when complete, so a partial dump never looks valid.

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

`npm test` starts an isolated stack (project `collabdocs-test`, port 3180), runs the API tests through nginx, then the stack tests (backup, persistence, failover, health, deploy), and removes the stack. It needs Docker and, for the deploy test, network access for image pulls. The deploy test clones the committed repository, so it only passes once the files are committed (set `DEPLOY_SOURCE=worktree` to test an uncommitted working tree).

## Known gaps

- The host, nginx and PostgreSQL are single points of failure.
- A replica whose process crashes is restarted by Docker automatically (about 1 s). A replica that is stopped or killed by an operator (`docker stop`, `docker kill`, `docker compose stop`) is not restarted: Docker treats that as intentional.
- A replica that hangs is routed around by nginx but is not restarted automatically; an operator has to restart it. The first request that reaches a hung replica waits the 5 s proxy timeout and is then retried on the other replica (`GET` and `PUT`). A `POST` (document creation) is deliberately not retried: if the first attempt had already been applied, a retry would create a duplicate document. So that one request can return `504`, and the client can simply create the document again.
- nginx looks up the addresses of `app1` and `app2` only when it starts. Compose restarts nginx automatically whenever it recreates a replica. If a replica comes back with a different address by another route (for example a Docker restart-policy restart after both replicas went down), run `docker compose restart nginx`.
- Host-loss recovery takes longer than 60 seconds, and works only if the dumps were copied off the host (see Backups). Anything written after the last dump is lost.
