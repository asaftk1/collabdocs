# CollabDocs: Architecture Decision Log

Running log, organized by phase (layer). Each decision records what was decided, why, advantages, disadvantages, what is given up, and what is deferred.
Status of every decision below: **approved by the Software Architect**.

---

# Phase 1: Platform (compute, storage, deployment, observability)

## 0. Context

### 0.1 Target environment
A single machine (local or one host) running Docker Compose. No cloud VM and no cloud provisioning in Phase 1.

### 0.2 Requirements referenced
NFR numbering follows the worksheet's own citations, counting from 0.

| Id | Requirement |
|---|---|
| FR1 | Deployable to a clean machine via a documented, reproducible procedure |
| FR2 | State survives recreation of the runtime (process, container, VM) |
| FR3 | Concurrent writes to the same document do not silently lose content |
| FR4 | An operator can determine system health without reading raw logs |
| NFR0 | Sized to MVP scale (about 1% of the year-1 goal of 100,000 concurrent users) |
| NFR1 | Read latency: p95 < 200 ms at MVP scale |
| NFR2 | Write throughput: sustained MVP-level writes complete without queuing or request loss |
| NFR3 | Recovery time: < 60 seconds after instance loss |
| NFR4 | Scale headroom: 10x MVP without re-architecture (re-tuning is fine; replacing the storage tier is not) |
| NFR5 | Deployment time: < 10 minutes from a fresh git clone to a working instance |

Quality-attribute ranking: **Performance > Resilience > Scalability > Consistency > Maintainability.**

### 0.3 Sizing math (shared by D1 and D2)
Assumptions (all explicit and open to challenge):
- **MVP = 1% of 100,000 = 1,000 concurrent users.** The year-1 figure is a growth target, so the MVP is the first launch cohort.
- **Write rate = 0.2 writes/s per concurrent user.** This is a conservative auto-save cadence of 1 PUT/s per typing user, with 20% of users typing at any moment.
- **Peak factor = 2x** the average.
- **Average document size = 20 KB** of plain text.
- **Users per concurrent user = 10** registered users per concurrent user (year 1).
- **Documents per user = 5.**

| Quantity | MVP | 10x MVP |
|---|---|---|
| Average writes/s (1,000 x 0.2; 10,000 x 0.2) | 200 | 2,000 |
| **Peak writes/s (x2)** | **400** | **4,000** |
| Peak write ingress (peak writes/s x 20 KB) | about 8 MB/s | about 80 MB/s |

Storage growth (no history is stored, so growth tracks document count, not write count):
- **MVP:** 1,000 concurrent x 10 = 10,000 users x 5 docs x 20 KB = 1,000,000 KB, about **1 GB**.
- **Year 1:** 100,000 concurrent x 10 = 1,000,000 users x 5 docs x 20 KB = 100,000,000 KB, about **100 GB** (fits one disk).

Reference points:
- The worksheet's own load test is 100 virtual users x 1 write/s = 100 writes/s. The design target (400 peak) is four times stricter.
- A single PostgreSQL node handles several thousand small-row writes per second. 4,000 peak writes/s at 10x is within one node, so tuning, not replacing the storage tier, covers NFR4.
- Each PUT sends the whole content, so at 10x the ingress (about 80 MB/s) is a larger concern than the write rate. That is a tuning concern, not an architecture change.

### 0.4 Contract changes this phase makes (the only ones)
Phase 0's API paths and document shape stay stable except for the change in D2b:
- The document gains a `version` integer.
- `PUT /api/docs/:id` requires `version` in the body.
- `PUT` can return `409`.
- New operational endpoints `GET /healthz` and `GET /metrics` (D5).

---

## D1. Compute model and horizontal scaling

**Affects:** FR1, NFR3, NFR4, Resilience.

### What was decided
- **Compute shape:** Docker containers, run by Docker Compose on a single host.
- **Instance count at MVP:** 2 stateless app replicas.
- **Load balancer:** a self-run nginx reverse proxy in front of the two replicas.

### Why
- Resilience ranks above Maintainability. Two stateless replicas keep serving if one app process dies, which is the NFR3 (recovery under 60 seconds) case that is most likely in practice.
- Failure of one replica: nginx stops routing to it. If the replica's process crashes, Docker's restart policy brings it back (measured: about 1 s to serve again, with no client-visible errors). A replica that is stopped or killed manually (`docker stop`, `docker kill`, `docker compose stop`) is **not** restarted, because Docker treats that as intentional; an operator has to start it. Either way the other replica keeps serving, well under the 60 s bound.
- Performance does not need two replicas. 400 peak writes/s fits one Node process, so the second replica is justified by Resilience and by Scalability (NFR4), not by load.
- It demonstrates the stateless-compute property that scale-out relies on: for 10x, add replicas and re-tune, with no architecture change.
- Compose gives a single declarative file for the whole stack, which serves FR1.

### Advantages
- Survives a single app-process or container failure with no operator action.
- Proves the app tier is stateless, so NFR4 is credible.
- nginx is a well-known, inspectable component.
- No cloud dependency, which matches the target environment.

### Disadvantages
- One more moving part (nginx) to configure, log and monitor.
- Two replicas mean per-replica in-process state, so there must be none beyond counters (see D5, D2).

### Accepted
The host, nginx and Postgres remain single points of failure. A replica that is stopped or killed manually stays down until an operator starts it.

### Given up
1. **Host-level high availability.** If the machine, the nginx container or the Postgres container is lost, service stops. This is also the NFR3 gap recorded in D3.
2. **Simplicity of a single process.** One container would be easier to run and debug. Two replicas plus a proxy add operational surface for protection against only one failure class.

### Alternatives rejected
- Single container with a restart policy: simplest, but one instance and no demonstration of scale-out.
- VM plus systemd: not reproducible without more tooling (hurts FR1).
- Cloud ECS/Kubernetes with a managed LB: real HA, but over-sized and excluded by the target environment.

### Deferred
- A second host and a managed or cloud load balancer: not planned in Phase 1 (infrastructure as code, see D4).
- Autoscaling.
- Sticky sessions (not needed while there is no real-time channel; real-time is Phase 2).

---

## D2. Storage type, engine and read-side caching

**Affects:** FR3, NFR1, NFR2, NFR4.

### What was decided
- **Primary storage:** PostgreSQL (relational).
- **Read-side caching:** none.
- **Invalidation policy:** not applicable, since there is no cache.
- Document table: one row per document with `id`, `title`, `content`, `created_at`, `updated_at` and `version` (D2b). An index on `updated_at` supports the newest-first list.
- Phase 0 JSON files in `data/` are **not** migrated: there is no real Phase 0 data worth keeping. The new system starts with an empty database, and the old files stay on disk, unused.

### Why
- With two replicas, only a shared database provides atomic writes visible to both (FR3). File-per-document on a volume cannot give two processes safe concurrent access.
- Postgres gives atomic, durable row writes, which removes the Phase 0 corrupt-file and partial-write failures.
- NFR2: 400 peak writes/s at MVP and 4,000 at 10x are within one Postgres node's range.
- NFR1: reads are indexed lookups, and the list is one query. A p95 under 200 ms has large margin at 1,000 concurrent users.
- NFR4: the storage tier does not need replacing at 10x. 100 GB in year 1 fits one disk.
- No cache, for three reasons:
  - No measured need at this scale.
  - An in-process cache would go stale across two replicas.
  - A shared cache adds invalidation logic and a Consistency risk, and Consistency outranks Maintainability.

### Advantages
- ACID writes, and one source of truth shared by all replicas.
- Handles the sized load with headroom.
- Query support for the document list.
- Strong tooling for backup (D3) and health checks (D5).

### Disadvantages
- A database server to run, configure, back up and secure.
- The Phase 0 "just files" simplicity is lost.
- Every read hits the database.

### Accepted
- Extra server to run.
- No cache headroom.
- Documents created with Phase 0 (local JSON files) are not carried over.

### Given up
1. **Cache-driven read headroom.** There is no fast path if reads grow past what the database serves directly; adding a cache later is a new decision.
2. **Zero-infrastructure simplicity** of local JSON files (also a Maintainability cost).

### Alternatives rejected
- MongoDB: matches the document shape, but the entity is flat and the engine gives no gain.
- JSON on a mounted volume: not safe with two replicas and does not fix FR3.
- Redis with persistence: weaker durability and awkward listing.

### Deferred
- Read cache (Redis/CDN) and its invalidation policy: only if measurements justify it (a later phase).
- Storage abstraction, repository and service layers: Phase 3. Phase 1 uses the driver directly in route handlers, as the worksheet requires.
- Version history and its storage growth: not requested in any phase.
- Pagination of the list: not requested; revisit if the list grows.
- Connection pool tuning and indexing beyond `updated_at`: re-tuning work at 10x.

---

## D2b. Concurrency control

**Affects:** FR3 (also Consistency in the ranking).

### What was decided
Optimistic concurrency, detection only:
- A `version` integer column. It starts at 1 on create and increases by 1 on every successful write.
- `version` is **required** on `PUT /api/docs/:id`. A request without it is rejected with 400.
- The update is a single atomic conditional write: it applies only if the stored version equals the client's version.
- On a version mismatch the server returns **409**, and the body carries **only the current version**.
- Detection only. There is no merge, and no content is returned in the 409.

### Why
- FR3 says concurrent writes do not silently lose content. Last-write-wins loses content silently, which fails Acceptance Criterion 3. Optimistic versioning makes the loss explicit: the losing writer is told.
- Requiring the version closes the loophole where a client omits it and silently overwrites. A rule with a bypass would not satisfy FR3.
- A conditional write in Postgres is atomic across both replicas, which is why D2 selected a database.
- Consistency ranks fourth and Performance first. A version check is one extra predicate on an indexed row, so there is negligible read or write cost.

### Advantages
- No silent loss: every lost write is signaled.
- No locks held between requests, so no impact on write throughput (NFR2).
- Small contract change, easy to test with two concurrent requests (Acceptance Criterion 3).

### Disadvantages
- The Phase 0 contract changes: the frontend must send the version it last read and handle 409. This is **a change to a stable contract and a Phase 0 client**, approved here.
- Returning only the version means the client cannot show the winning text from the 409 alone.
- A user whose save is rejected has no automatic path to recover their text unless the client keeps it.
- The `beforeunload` keepalive flush can now hit a 409 with no one to see it.

### Accepted
Detection only. Resolving a conflict is not attempted in this phase.

### Given up
1. **Automatic conflict resolution.** There is no merge, so the loser has to act manually.
2. **Backward compatibility** with Phase 0 clients, since a missing version is rejected.

### Alternatives rejected
- Atomic update with last-write-wins: no contract change, but silent loss; fails FR3.
- Row locks: serializes writers but still last-write-wins.
- Optional version: leaves a silent-loss bypass.

### Deferred
- Conflict handling and merging, real-time sync and cross-tab updates: Phase 2.
- A good user experience for 409 (showing the current text, retry): Phase 2. In Phase 1 the editor needs only a minimal, explicit response so the failure is not silent.

---

## D3. State vs compute placement

**Affects:** FR2, NFR3.

### What was decided
- **Where state lives:** the Postgres container, on a Docker **named volume**.
- **Where compute runs:** stateless app containers (two replicas) and nginx, on the same host.
- **What makes state outlast compute:** the named volume mount. Destroying and recreating any container, or the whole Compose stack, leaves the volume and its data in place.
- **Recovery when compute is lost:**
  - *App process crashes:* automatic. nginx stops sending to the failed replica and Docker's restart policy brings the container back (measured about 1 s to serve again, with no client-visible errors). Within NFR3's 60 s.
  - *App container stopped or killed manually* (`docker stop`, `docker kill`, `docker compose stop`): **not restarted**. Docker treats it as intentional, so an operator has to start it. The other replica keeps serving in the meantime.
  - *App process hung:* also not restarted. nginx routes around it after the proxy timeout (the first request waits up to 5 s, then succeeds on the other replica), and an operator restarts it. This is the confirmed meaning of NFR3: service recovery, not capacity recovery.
  - *Host lost:* **manual** restore from a scheduled `pg_dump` onto a new host. This **does not meet 60 s** and is documented as an accepted gap. **This path exists only if the operator keeps copies of the dumps off the machine.** Dumps are written to a configurable backup directory on the host (`BACKUP_DIR`). If the host or its disk is lost, dumps that exist only there are lost with it. Copying them off the host is a manual, documented operator step in Phase 1.

### Why
- FR2 (state survives recreation of the runtime) is met directly by the volume boundary, and is testable by destroying and rebuilding the runtime (Acceptance Criterion 2).
- NFR3 is met for the likely failures (a crashing or hung replica: the other one keeps serving) and explicitly not met for host loss. The gap is recorded, not hidden.
- A named volume is portable, avoids host permission problems, and is managed by Docker.
- Dumps are the only protection against disk or host loss, and they protect only if they live somewhere that survives the host. Phase 1 does not automate off-host copying, so the host-loss recovery claim depends on an operator step (see Accepted).

### Advantages
- State and compute are separated by one clear boundary.
- Recovery for the common failure is automatic.
- Backups with `pg_dump` are simple and restorable on any host.

### Disadvantages
- The volume lives on the host's disk. Disk or host loss loses the data since the last backup.
- Restore is a manual procedure.
- The data loss window equals the backup interval (RPO is the schedule).
- Off-host protection depends on the operator copying dumps away. If they do not, host or disk loss loses both the volume and the dumps.

### Accepted
Host-loss recovery is manual, does not meet 60 s, is documented, and is possible only if the operator keeps dump copies off the machine.

### Given up
1. **Host-loss recovery time.** NFR3 is not met for loss of the whole host.
2. **Zero data loss.** Anything written after the last scheduled dump is lost if the disk is lost, and everything is lost if the dumps were never copied off the host.

### Alternatives rejected
- Managed database: cost and provider dependency, excluded by the target environment.
- Bind mount: fragile host paths and permissions.
- Streaming replica with automatic failover: would close the gap, but is beyond Phase 1.

### Deferred
- Replication, standby and automatic failover (closes the host-loss gap): a later phase if required.
- Point-in-time recovery and continuous archiving.
- Automated off-host backup copying (for example rclone or object storage). In Phase 1 the operator copies dumps off the host manually.
- Backup interval and retention values: set in the spec.

---

## D4. Reproducibility mechanism

**Affects:** FR1, NFR5.

### What was decided
**Docker Compose + Dockerfile + README.**
- A Dockerfile builds the app image.
- One Compose file defines app (2 replicas), nginx and Postgres with its volume.
- A README documents the procedure from a fresh `git clone` to a working instance.

### Why
- FR1: one Compose file and one documented command make deployment reproducible and removes the undocumented manual steps (Problem 2).
- NFR5: from a fresh clone to a running stack in under 10 minutes. Image pulls and the build dominate the time, and no cloud provisioning is involved.
- It matches the target environment: one machine, no cloud.
- Maintainability ranks last, but a single declarative file keeps the cost low anyway.

### Advantages
- One command brings up the whole stack, including the database.
- The environment is identical on any Docker host, which helps onboarding and disk-loss recovery.
- Few concepts for a single developer to keep in mind.

### Disadvantages
- Single host only.
- The first build and image pull need network access and time.
- The procedure itself must be tested (see Acceptance Criterion 1).

### Given up
1. **Machine provisioning.** The host and Docker must already exist; the procedure begins from a machine with Docker.
2. **Multi-environment management.** There is no staging or production separation in Phase 1.

### What changes at 15 developers vs 1
- CI builds and tests images on every change.
- A container registry holds versioned images, instead of each person building locally.
- Per-environment configuration and secrets handling.
- Infrastructure as code (Terraform or similar) for shared environments.
- Ownership of the deployment procedure moves from one person to a team.

### Alternatives rejected
- Terraform/Pulumi/CDK: provisions cloud machines, which are excluded.
- Ansible/Chef/Puppet: heavier than needed for one host.
- Shell scripts plus README: cheap, but drift-prone.

### Deferred
- Infrastructure as code and cloud provisioning, a registry, CI/CD pipelines: not in Phase 1 (cloud provisioning is explicitly out; CI at the 15-developer point).
- Secrets management and per-environment config.
- Multi-host deployment.

---

## D5. Observability baseline

**Affects:** FR4, NFR3.

### What was decided
- **Logging:** structured JSON to stdout, one line per request (for example method, path, status, duration).
- **Health:** `GET /healthz` runs a `SELECT 1` against Postgres with a timeout of about 1 second. It returns **200** when it succeeds and **503** when storage is unreachable or the timeout is exceeded.
- **Metrics:** in-process counters and a `GET /metrics` endpoint, exposing **request count, error count and overall p95 latency**.

### Why
- FR4: an operator needs the system state without reading raw logs. `/healthz` and `/metrics` provide that, and Acceptance Criterion 4 requires the health signal to detect storage unavailability. A process-alive-only check would fail it.
- NFR3: `/healthz` does not restart anything. Docker's restart policy ignores health status; it reacts only to a container whose process exits (see D1, D3). nginx's passive checks (see D1) react to failed real requests, not to `/healthz`. What `/healthz` gives NFR3 is detection: an operator, and Docker's own health status (`docker compose ps`, startup ordering, `--wait`), can see which replica is unhealthy without reading logs.
- The health check ties to D2, so a replica that cannot reach Postgres reports unhealthy (503) instead of looking fine.
- The 1 second timeout keeps the check fast and bounded.
- JSON logs are machine-parseable, which is a minimum basis for later tooling at almost no cost.
- Counters are minimal and add negligible overhead, which suits Performance first.

### Advantages
- Cheap, with no external services.
- Health reflects the real dependency (storage).
- Enough numbers to see the load, error rate and tail latency.

### Disadvantages
- Metrics are **per replica**. With two replicas behind nginx, a request to `/metrics` shows one replica's counters; the numbers are not aggregated across the stack unless each replica is queried separately.
- Counters reset on restart.
- One overall p95 hides slow individual routes.
- No history and no alerting: a person has to look.

### Given up
1. **Per-route and per-status breakdowns, and p50.** Only overall p95, count and error count are exposed.
2. **Aggregated, historical, alerting observability.** Nothing watches or stores the numbers.

### Explicitly deferred to Phase 2
- Third-party monitoring services (Sentry, Datadog), per the worksheet constraint.
- A metrics collection server, dashboards, alerting rules.
- Distributed tracing and log aggregation.
- Per-route metrics and finer latency percentiles.
- Aggregated metrics across replicas (also depends on how replicas are scraped).

---

## Decisions Made: summary table

| # | Decision | Chosen | Main driver | Accepted gap |
|---|---|---|---|---|
| D1 | Compute | Docker Compose, 2 app replicas, nginx | Resilience > Maintainability; NFR3 | Host, nginx and Postgres are single points of failure |
| D2 | Storage | PostgreSQL, no cache | FR3 atomic writes shared by 2 replicas; NFR1, NFR2, NFR4 | Extra server; no cache headroom |
| D2b | Concurrency | Optimistic `version`, required on PUT, 409 returns current version, no merge | FR3 | No merge; Phase 0 clients break |
| D3 | State placement | Postgres on a named volume; manual `pg_dump` restore after host loss | FR2, NFR3 | Host-loss recovery over 60 s, and only if dumps were copied off the host |
| D4 | Reproducibility | Compose + Dockerfile + README | FR1, NFR5 | No provisioning; single host |
| D5 | Observability | JSON logs, `/healthz` with `SELECT 1`, `/metrics` (count, errors, overall p95) | FR4, NFR3 | Per-replica metrics; no history or alerting |

## Spec-step choices (approved)
These implementation-level choices were made while turning the decisions above into `phase1-spec.md`. Each was approved by the Software Architect.

| Item | Choice | Detail |
|---|---|---|
| 1. Editor behavior on 409 (D2b) | **1B** | On 409 autosave stops, the user's text stays in the textarea, and a banner offers "Copy my text" and "Reload (discard mine)". Before each PUT (including the unload flush) the unsent text is kept in `localStorage` and cleared only after a 200. On the next page load a differing draft is offered for restore. Nothing is retried or overwritten automatically, because that would break FR3. |
| 2. nginx failure detection (D1) | **2B** | Passive checks only (open-source nginx has no active checks), plus a Docker healthcheck per replica for visibility and startup ordering. NFR3 means service recovery: a crashed or hung replica is covered by the other replica within 60 s; restoring a hung replica needs an operator. |
| 3. Per-replica metrics (D5) | **3C** | Two explicitly named services, `app1` and `app2`; nginx exposes `/_replica/app1/...` and `/_replica/app2/...`. The operator sums the two replicas by hand. No new component. |
| 4. Backups (D3) | **4C** | Hourly `pg_dump`, keeping the 24 newest hourly and 7 newest daily dumps, run by a `backup` Compose service into a bind-mounted `BACKUP_DIR`. Copying dumps off the host is a manual operator step. |
| 5. 409 body (D2b) | **5A** | `{ "error": "Version conflict", "currentVersion": n }`, with no content. A missing or invalid `version` is a 400. |
| 6. Migration of Phase 0 data (D2) | **Removed (was 6A)** | Approved as 6A (a one-off import script), then removed by the Software Architect before it was built, because there is no real Phase 0 data worth migrating. The system starts with an empty database. |
| 7. Tests (all acceptance criteria) | **7A** | Node's built-in `node:test`, no test dependencies. API tests against the running stack, destructive stack tests run last on an isolated Compose project. |
| 8. Schema bootstrap (D2) | **8C** | A one-shot `schema` Compose service applies numbered SQL migrations under an advisory lock before the apps start. |
| 9. Backup healthcheck (D3, 4C; added in 1e) | **`backup.sh --check` as a script mode** | The `backup` service healthcheck runs `scripts/backup.sh --check` instead of an inline command in `docker-compose.yml`. Healthy means the newest hourly dump is younger than 2 x `BACKUP_INTERVAL_SECONDS`; Docker only reports this and restarts nothing. Reason: testability of the stale-dump case outweighs the extra mode and the file-naming coupling. An inline YAML one-liner could not be run directly by a test, while the script mode is tested for no dump, a fresh dump, a stale dump and a different interval. Cost: the dump file naming (`collabdocs-*.dump`, sortable timestamps) is relied on in two places, the dump and prune code and `--check`, so a rename must update both. One more mode to document. |
| 1e operations choices | **A1, B1, C1** | A1: the `backup` container runs as `BACKUP_UID:BACKUP_GID` so dumps on the host belong to the operator (1000 is only a default; the README tells the operator to set both from `id -u` and `id -g`). B1: a failed dump is logged and retried at the next interval, and the healthcheck reports staleness (detection only, no restart). C1: restore with `pg_restore --clean --if-exists --no-owner` into the database the `schema` service already prepared. |
