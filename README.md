# CollabDocs

A real-time collaborative document editor, designed and built as a systems-engineering exercise: requirements with numbers, an architecture decision for every trade-off, and a test that proves every acceptance criterion.

Two people can type in the same document at the same moment, on different server replicas, and neither loses a character.

![Editor](docs/screenshots/03-editor.png)

## Features

- **Live co-editing.** Concurrent typing is merged with a CRDT (Yjs). No locks, no "someone else changed this document" errors.
- **Sharing with roles.** Owner, Editor and Viewer. A Viewer's edits are rejected on the server, and losing access disconnects the live session.
- **Revision history.** Snapshots on a time rule or when a different person saves. Any revision can be restored.
- **Sign-in through WorkOS** (email and password, or Google). The app then runs its own server-side session, so it can revoke access at once.
- **Unsent text survives a closed tab or a crash.** The browser keeps a local copy in IndexedDB.
- **Dark mode and phone layout.**
- **Monitoring.** Prometheus, Alertmanager and a Grafana dashboard, all set up as code.

## Screens

| Sign in | Your documents |
|---|---|
| ![Sign in](docs/screenshots/01-login.png) | ![Documents](docs/screenshots/02-documents.png) |

**Live co-editing across two replicas.** Bob types on replica `app2`, and Alice's tab on `app1` shows the line at once (relayed through Redis):

| Alice (app1) | Bob (app2) |
|---|---|
| ![Alice](docs/screenshots/04a-coedit-alice.png) | ![Bob](docs/screenshots/04b-coedit-bob.png) |

| Sharing | Revision history |
|---|---|
| ![Share](docs/screenshots/05-share.png) | ![History](docs/screenshots/06-history.png) |

| Dark mode | Phone |
|---|---|
| ![Dark](docs/screenshots/08-editor-dark.png) | <img src="docs/screenshots/09-editor-mobile.png" alt="Phone" width="300"> |

**Grafana dashboard** (5xx share, request rate, p95 latency per route, replicas up, login p95, sockets):

![Grafana](docs/screenshots/10-grafana.png)

## Architecture

```mermaid
flowchart LR
    B1[Browser A] & B2[Browser B] -->|HTTP + WebSocket| N[nginx<br/>load balancer, rate limits]
    N --> A1[app1<br/>Node + Express + Socket.IO]
    N --> A2[app2<br/>Node + Express + Socket.IO]
    A1 <-->|pub/sub fan-out| R[(Redis)]
    A2 <-->|pub/sub fan-out| R
    A1 --> P[(PostgreSQL)]
    A2 --> P
    A1 & A2 -.->|code exchange| W[WorkOS]
    PR[Prometheus] -.->|scrape /metrics| A1 & A2
    PR --> AM[Alertmanager]
    PR --> G[Grafana]
    BK[backup service<br/>hourly + daily pg_dump] --> P
```

- **Two stateless replicas behind nginx.** One Node process is enough for the MVP load. The second replica is there for resilience, and it proves the app tier holds no state, so scaling out needs no redesign.
- **PostgreSQL is the one shared store.** Every write is one atomic statement.
- **Redis is a soft dependency.** It only relays live updates between replicas. Without it each replica keeps serving its own users, and saving still works.
- **Clean layering.** Domain, application, infrastructure and web live in separate folders. Libraries sit behind ports and adapters, with one composition root (`server.js`). A test fails if a layer imports something it must not.

The full decision log is in [`docs/architecture-decisions.md`](docs/architecture-decisions.md), and 13 ADRs are in [`adrs/`](adrs/README.md).

## Requirements and how they are verified

| Requirement | Target | Measured | Test |
|---|---|---|---|
| Read latency (NFR1) | p95 < 200 ms | asserted at 100 writes/s | `tests/load/load.test.js` |
| Write latency, PUT (NFR2) | p95 < 200 ms, no failed requests | **9.3 ms** at 100/s, **10.6 ms** at 400/s | `tests/load/load.test.js` |
| Edit reaches the other user (NFR2) | p95 < 500 ms | **5.0 ms** at 100 updates/s | `tests/load/collab-persist.test.js` |
| Recovery after a replica dies (NFR3) | < 60 s | about **1 s**, with no client errors | stack failover tests |
| Fresh clone to running stack (NFR5) | < 10 min | the README deploy block, run end to end | `tests/stack/deploy.test.js` |

How the load test works:
- **Open loop.** Requests go out on a fixed schedule, so a slow server cannot hide behind fewer requests (no coordinated omission).
- **Warmup, then a 60 s window.** The test also checks that p95 in the last 10 s stays under 2× the first 10 s, which catches slow degradation.
- **The client checks itself.** It measures its own timer lag and compares its numbers with each replica's `/metrics`.

**Why p95 and not the maximum?** A maximum is one sample. A single GC pause or disk flush sets it, so it changes from run to run and makes a test flaky. An average hides the slow tail that users actually feel. The report still prints p50, p99 and max, and every failed request is counted on its own and must be zero.

## Failure modes

| What fails | What happens |
|---|---|
| One app replica | nginx stops sending to it, and Docker restarts it in about 1 s |
| Redis | Each replica keeps serving its own users. Only live updates between replicas stop |
| PostgreSQL | `503 Storage unavailable` (never a misleading 401), and the client retries with backoff |
| SIGTERM / redeploy | Pending edits are flushed to the database before the process exits |
| Missed event | A 60 s reconciliation loop closes any socket whose session or access is gone |

## Testing

All tests use `node:test` only (no test framework), with in-memory doubles that pass the same contract tests as the real adapters, and a fake WorkOS. So the whole suite runs from a clean checkout without any secrets.

```bash
npm ci
npm run test:unit      # domain, application, UI and layer rules
npm run test:api       # HTTP and socket API against a running stack
npm run test:stack     # failover, backups, deploy from the README
npm run test:load      # the performance requirements above
npm test               # everything
```

Earlier tests are **frozen**: a guard compares them with a git baseline, so no change can quietly weaken or delete a test.

## Quick start

You need Docker with Compose v2, and a WorkOS account (free) for sign-in. Setting up the WorkOS dashboard is described in [`docs/OPERATIONS.md`](docs/OPERATIONS.md#sign-in-through-workos-phase-2e).

<!-- deploy:start -->
```bash
# Replace <REPO_URL> and <BRANCH> (main).
git clone --branch <BRANCH> <REPO_URL> collabdocs-repo
cd collabdocs-repo
cp .env.example .env
printf 'BACKUP_UID=%s\nBACKUP_GID=%s\n' "$(id -u)" "$(id -g)" >> .env
mkdir -p backups
# Now edit .env: set POSTGRES_PASSWORD (letters and digits only), WORKOS_API_KEY and WORKOS_CLIENT_ID. Compose refuses to start while any is empty.
docker compose up -d --build --wait
```
<!-- deploy:end -->

Then open <http://localhost:3000>. Grafana is on <http://127.0.0.1:3001>.

Operating the stack (logs, reaching one replica, backups and restore, wiping data, monitoring) is covered in [`docs/OPERATIONS.md`](docs/OPERATIONS.md).

## Known gaps

These are recorded on purpose, not forgotten:
- **No TLS yet.** Serve it only on a trusted network, or put TLS termination in front of nginx and set `COOKIE_SECURE=1`.
- **One host is a single point of failure.** The replicas cover a crashed process, not a lost machine.
- **Load figures come from a development machine.** The load generator shares the CPU with the stack, and the test content compresses well, so real write cost is understated.
- **Scaling beyond 10× is estimated, not measured.** See [`docs/scaling-roadmap.md`](docs/scaling-roadmap.md) for what breaks first at 10K, 100K and 1M concurrent users. Backups and revision history give out before CPU does.

## Tech stack

Node.js, Express, Socket.IO, Yjs (CRDT) with CodeMirror, PostgreSQL 16, Redis 7, nginx, Docker Compose, WorkOS AuthKit, Prometheus, Alertmanager, Grafana, Terraform (AWS sketch in `infra/terraform`). The client is plain HTML, CSS and JavaScript, with no framework.

## Documentation

| | |
|---|---|
| [`docs/architecture-decisions.md`](docs/architecture-decisions.md) | Every decision, with the options considered, the trade-off and when to revisit it |
| [`adrs/`](adrs/README.md) | 13 Architecture Decision Records |
| [`docs/scaling-roadmap.md`](docs/scaling-roadmap.md) | From MVP to 1M concurrent users: break points and rough cost |
| [`docs/phase6-analysis.md`](docs/phase6-analysis.md) | Patterns used, plus CQRS, event sourcing and microservices verdicts |
| [`docs/openapi.yaml`](docs/openapi.yaml) | HTTP API |
| [`docs/OPERATIONS.md`](docs/OPERATIONS.md) | Deploy, operate, back up, restore |
| `docs/phase*-summary.md` | What each build phase delivered, and how it was proven |
