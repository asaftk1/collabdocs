# CollabDocs

A collaborative document editor, built in phases. This README covers the Phase 1 platform: nginx in front of two stateless app replicas, backed by PostgreSQL on a named Docker volume.

## Prerequisites

- Docker with the Docker Compose plugin (v2 or later)
- git

## Deploy

<!-- deploy:start -->
```bash
git clone --branch CollabDoc <repo-url> collabdocs-repo
cd collabdocs-repo/projects/CollabDocs
cp .env.example .env
docker compose up -d --build --wait
```
<!-- deploy:end -->

Then open <http://localhost:3000> (the port is `HTTP_PORT` in `.env`).

Before the first start, edit `.env` and set your own `POSTGRES_PASSWORD` (letters and digits only). The start command returns when the database, the schema step, both app replicas and nginx are healthy.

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

### Health and metrics

| What | How |
|---|---|
| Is the system healthy? | `curl -i http://localhost:3000/healthz` returns `200 {"status":"ok","instance":"app1"}`, or `503 {"status":"unavailable",...}` when that replica cannot reach the database (checked with `SELECT 1`, 1 s timeout). Through nginx this reaches one of the two replicas. |
| Check one replica | `curl http://localhost:3000/_replica/app1/healthz` and `.../_replica/app2/healthz` |
| Docker's view | `docker compose ps -a` shows `healthy` or `unhealthy` per service (it uses `/healthz`). Docker only reports this; it never restarts a container because it is unhealthy. |
| Numbers | `curl http://localhost:3000/_replica/app1/metrics` returns, per replica, `requests.total`, `requests.errors` (responses with status 500 or above), and the overall p95 latency in ms over the last 1,000 requests. `/healthz` and `/metrics` calls are not counted. Counters reset when the replica restarts. Add the two replicas together by hand. |
| Logs | `docker compose logs app1 app2`: one JSON object per line with `ts`, `level`, `instance`, `method`, `path`, `status` and `durationMs` for each request, plus startup, shutdown and storage-error lines. |

Not in Phase 1: history, dashboards, alerting, tracing and third-party monitoring (Phase 2).

## Tests

`npm test` starts an isolated stack (project `collabdocs-test`, port 3180), runs the API tests through nginx, then the stack tests (persistence, failover, deploy), and removes the stack. It needs Docker and, for the deploy test, network access for image pulls. The deploy test clones the committed repository, so it only passes once the files are committed (set `DEPLOY_SOURCE=worktree` to test an uncommitted working tree).

## Known gaps

- The host, nginx and PostgreSQL are single points of failure.
- A replica whose process crashes is restarted by Docker automatically (about 1 s). A replica that is stopped or killed by an operator (`docker stop`, `docker kill`, `docker compose stop`) is not restarted: Docker treats that as intentional.
- A replica that hangs is routed around by nginx but is not restarted automatically; an operator has to restart it. The first request that reaches a hung replica waits the 5 s proxy timeout and is then retried on the other replica (`GET` and `PUT`). A `POST` (document creation) is deliberately not retried: if the first attempt had already been applied, a retry would create a duplicate document. So that one request can return `504`, and the client can simply create the document again.
- nginx looks up the addresses of `app1` and `app2` only when it starts. Compose restarts nginx automatically whenever it recreates a replica. If a replica comes back with a different address by another route (for example a Docker restart-policy restart after both replicas went down), run `docker compose restart nginx`.
- Host-loss recovery takes longer than 60 seconds (backups arrive in a later step of this phase).
- The editor page does not yet send `version`, so saving from the browser fails until the frontend step.
