# CollabDocs scaling roadmap (Phase 6)

Four progressive stages, from today's MVP to 1M concurrent users. For each stage: what breaks first (a concrete break point with its number), what changes in the architecture, and a rough cost. The inputs are decided in P6-D5 (`architecture-decisions.md`, Phase 6, with its amendment of 2026-11-24); the verdicts this roadmap points to (CQRS later, no Event Sourcing, at most three services) are P6-D6 and P6-D7.

**These numbers are estimates, not measurements.** Every load figure comes from the Phase 1 sizing assumptions (D1, D2) and the Phase 2 sizing table; the only measured write figure is the write p95 at 100 and 400 writes/s (P5-D4). That measurement understates real write cost: the load test saves `'x'.repeat(...)`, which Postgres compresses to almost nothing, and its 60 s runs never record a revision (`tests/load/load.test.js` lines 168-170; the time rule is 10 minutes, P4-D4). The 1M stage and every cost in units are order of magnitude only.

## Inputs

### Load per stage

Stage unit: concurrent users (P6-D5 S1). Per concurrent user (log, D1/D2 sizing and Phase 2 sizing): 0.2 writes/s average, peak x2, 20 KB per document, 10 registered users, 5 documents per user, 1.5 sockets. Typists at peak are 20% of concurrent users x2 (Phase 2 sizing), each sending at most 10 deltas/s (P2-D3, an upper bound, not an average). Phase 2 sized sockets and typists only up to 10x; the 100K and 1M figures for both are extrapolated (assumption).

| | MVP | 10K | 100K | 1M |
|---|---|---|---|---|
| Concurrent users | 1,000 (D1 sizing) | 10,000 (NFR4 10x) | 100,000 (year-1 target, D1 sizing) | 1,000,000 (assumption, extrapolated) |
| Registered users (x10) | 10K | 100K | 1M | 10M |
| Peak writes/s (x 0.2 x 2) | 400 | 4,000 | 40,000 | 400,000 |
| Peak PUT ingress (x 20 KB) | 8 MB/s | 80 MB/s | 800 MB/s | 8 GB/s |
| Open sockets (x 1.5) | 1,500 | 15,000 | 150,000 (assumption, extrapolated) | 1.5M (assumption, extrapolated) |
| Delta messages/s published, upper bound (typists x 10) | 4,000 | 40,000 | 400,000 (assumption, extrapolated) | 4M (assumption, extrapolated) |
| Document storage (x 10 x 5 x 20 KB) | 1 GB | 10 GB | 100 GB | 1 TB |
| History per year, upper bound (P4-D4 4a: 24 h of typing, no retention), time rule / change-of-saver rule | 0.2 / 0.4 TB | 2 / 4 TB | 20 / 40 TB (scaled, assumption) | 200 / 400 TB (scaled, assumption) |
| History per year, 8 active hours a day (assumption), time rule / change-of-saver rule | about 70 / 130 GB | about 0.7 / 1.3 TB | about 7 / 13 TB | about 70 / 130 TB |

The first history row is the sourced upper bound of P4-D4, which assumes the average save rate around the clock. The second row is an assumption: the concurrent-user figure is reached during about 8 hours of the day and typing is near zero the rest, so history grows a third as fast (P6-D5 S3).

### The backup and history trigger

P4-D4's storage "Revisit when" fires on whichever comes first: the backup volume passes 70% of its disk, the hourly dump no longer finishes within its hour, or the revisions table passes 100 GB. The 100 GB is a threshold the log chose, not a technical limit of Postgres; **the real break is the backup scheme**: `scripts/backup.sh` keeps 24 hourly and 7 daily dumps (`KEEP_HOURLY=24`, `KEEP_DAILY=7`), and every one of the 31 holds all documents and all history, so the backup volume grows about 31 times faster than the data. Assumption for dating it: a 1 TB backup disk, raw dumps (`pg_dump -Fc` compression not measured). The hourly-dump-duration trigger is not dated: no dump speed has been measured.

| Time until the trigger fires | MVP | 10K | 100K | 1M |
|---|---|---|---|---|
| Backups pass 70% of 1 TB (31 x documents + history; assumption), history at the upper bound | about 3-6 weeks | about 1-2 days | already exceeded by the documents alone (31 x 100 GB = 3.1 TB) | already exceeded |
| Same, 8 active hours a day (assumption) | about 9-17 weeks | about 3-7 days | already exceeded | already exceeded |
| Revisions pass 100 GB, upper bound (P4-D4 4a) | about 3-6 months | about 9-18 days | about 1-2 days (assumption, scaled) | hours (assumption, scaled) |
| Same, 8 active hours a day (assumption) | about 9-17 months | about 4-7 weeks | about 3-5 days | about 7-12 hours |

### Cost method

P6-D5 S2, method C: a dollar figure only where a source exists; every other compute cost is in **units** of one instance price; nothing else is priced.

- **1 unit** = one AWS EC2 on-demand **m7i.xlarge** (4 vCPU, 16 GiB), us-east-1, Linux, **$0.2016 per hour**, source https://aws.amazon.com/ec2/pricing/on-demand/ (fetched 2026-11-24). $0.2016 x 730 h = **about $147 per month per unit** (assumption: 730 hours per month; compute only, no EBS, data transfer or managed services).
- **WorkOS:** free up to 1M MAU, then $2,500 per month per extra million (log, P2-E1 cost line, source workos.com/pricing as recorded there; assumption: MAU = registered users, the upper bound of the Phase 2 sizing).
- Object storage, block storage, managed databases, load balancers and data transfer are **not priced**. From Stage 3 on they are likely to dominate the bill, so each cost line names what it leaves out; the unit figure is compute only.
- How many units a stage needs is an assumption in every case: no stage beyond the MVP has been measured. From Stage 2 on, the counts scale with the load rows above (assumption: one Redis node and one Postgres primary per unit, Postgres at the Stage 2 ratio of 2 units per 4,000 writes/s).

## Stage 1: MVP (1,000 concurrent users)

Today's system as built: one Docker Compose host, nginx, two stateless Node replicas, PostgreSQL 16, Redis 7 (ADR 0002, ADR 0003, ADR 0005).

- **Break point:** backups plus revision history. With a 1 TB backup disk (assumption) and history at the P4-D4 4a upper bound (0.2-0.4 TB per year), the 31 dumps pass 70% of the disk in about 3-6 weeks (about 9-17 weeks with 8 active hours, assumption); the 100 GB revisions trigger follows in about 3-6 months. Load has headroom: measured write p95 is 10.6 ms at 400 writes/s (P5-D4, median of three paired runs, on compressible content) against the 200 ms limit of AC5; Redis receives at most 4,000 published delta messages/s, against the about 100,000 per node P2-D3 assumes (a message-rate ratio of about 4%, not a CPU figure).
- **Architectural change:** none for load. For storage, P4-D4's own answer, in its order: compression or delta storage of revisions first, then a retention policy, which needs a change to FR3 (product and legal); and fewer full copies of history in the dumps. The known non-load gaps stay: one host is a single point of failure (ADR 0002), and read p95 < 200 ms is asserted only at 100 writes/s; the 400 writes/s run is report-only (`tests/load/load.test.js` lines 3-4 and 441-442).
- **Rough cost:** 1 unit, about $147 per month (assumption: the whole Compose stack fits on one 4 vCPU / 16 GiB instance; the development machine it runs on today has no recorded specs, and the 10.6 ms was measured there, not on the priced instance; the backup disk is not priced); WorkOS $0 at 10K MAU (P2-E1).

## Stage 2: 10K (10,000 concurrent users, NFR4 10x)

- **Break point:** first, backups plus revision history (P6-D5 amendment): the 31 dumps of 10 GB of documents already take 310 GB, and with history at 2-4 TB per year (P4-D4 4a upper bound at 10x) a 1 TB backup disk passes 70% in about 1-2 days (about 3-7 days with 8 active hours; both assumptions); the 100 GB revisions trigger follows in about 9-18 days. Second, write load on one Postgres primary: 4,000 writes/s of 20 KB full text is about 80 MB/s of row rewrites plus WAL, which is not the "several thousand small-row writes per second" D2 counts on for one node; nothing has measured it, since the load test content compresses (see the top of this file).
- **Architectural change:**
  - History leaves the full dumps: compression or delta storage of revisions, a retention policy (FR3 change, P4-D4), and history backed up separately (for example archived once instead of copied into every hourly dump). This is the ADR 0002 trigger in full: "load or RPO outgrow one host and hourly dumps".
  - Postgres on its own, larger host; still one primary (D2, and P2-D3's NFR4 sketch: "persistence stays at 4,000 writes/s on one Postgres"), with the first real load test on realistic, non-compressible content to confirm it.
  - Multi-host (the same ADR 0002 trigger): replicas on more than one host behind an external load balancer; the replicas stay stateless (D3 put all state in Postgres and Redis). Two replicas would each take 2,000 PUT/s (JSON parse plus a SHA-256 of 20 KB) and relay about 20,000 deltas/s; none of that is measured, so the replica count is set by a load test (assumption: about 3 units of replicas, see the cost line).
  - Real-time fan-out moves to the sharded Socket.IO Redis adapter, as P2-D3's NFR4 sketch prescribes for 10x. With the current adapter every published message is delivered to every replica, so Redis output is about 40,000 x the number of replicas: with 3 replicas about 120,000 messages/s, already past the about 100,000 per node P2-D3 assumes (P2-D3 does not say whether that figure is input or output; assumption). P2-D3's own trigger is 50% CPU, which has to be measured.
  - nginx is checked, not re-architected: 15,000 sockets are about 30,000 connections (client plus upstream), and with `worker_processes auto` and `worker_connections 8192` per worker (`nginx/nginx-main.conf`) a 4-core host allows about 32,768, which the file's own comment calls "re-tuning only" at 10x. The risks are uneven load across workers and the core count of each host. All 80 MB/s of PUT ingress (about 640 Mbit/s) crosses it (assumption: a 1 Gbit/s link, about 64%).
  - The pool is a tuning note, not a break point (P6-D5 amendment): about 16 busy connections (P4-D7b 7b-5: two queries of about 2 ms per save), about 24 with the three separate checkouts a PUT takes (session lookup, load, save) at the same 2 ms, and about 42 by Little's law with the 10.6 ms p95, which overstates it (a p95 instead of the mean, end-to-end time). Fixed by config (`max: 20` in `src/infrastructure/adapters/postgres.js`). The actual limit comes with more replicas: each brings 20 connections, and `max_connections` (default 100) allows up to 4 replicas (`README.md`), so the pooler named in P4-D7b (PgBouncer) comes with multi-host. `db_pool_waiting` (P4-D7b) shows it first.
  - The microservices load trigger of P6-D6 (around 10,000 concurrent users, assumption) is reached here; per P6-D6 it is answered first inside the monolith (more replicas, the sharded adapter), not by extraction.
- **Rough cost:** about 6 units, about $880 per month (assumption: 3 units for the API replicas, 2 for Postgres, 1 for Redis, the pooler and monitoring; the load balancer, the backup disk and the history archive are not priced); WorkOS $0 at 100K MAU (P2-E1).

## Stage 3: 100K (100,000 concurrent users, the year-1 target)

- **Break point:** the single Postgres primary. 40,000 full-text writes/s of 20 KB is about 800 MB/s of row data before the WAL and the revision inserts, ten times Stage 2's unmeasured 80 MB/s and far past what D2 counts on for one node. Next: Redis at up to 400,000 published messages/s is about 4 times the 100,000 per node P2-D3 assumes, so about 8 nodes at P2-D3's 50% trigger (assumption, extrapolated). Storage: 100 GB of documents, the D2 "outgrows one node" trigger, plus up to 20-40 TB of history per year (P4-D4 4a, scaled, assumption); full dumps of it no longer fit any single backup disk.
- **Architectural change:**
  - **Not decided: shrink the write before splitting the database.** Save-as-diff (the client sends only the changed part on save, still last-write-wins with the version/409) would cut writes, WAL, ingress and history together; it reopens the full-text save payload of ADR 0006 / P2-D3b, which this roadmap does not decide.
  - **Documents split across several Postgres primaries (sharding by document id).** Partitioning tables on one primary adds no write capacity, so the split is across nodes. The document id is the natural shard key: the Document aggregate (ADR 0009) and its revisions (ADR 0010) never span two documents, so the save and its revision stay in one transaction on one shard (P4-D5 5a; the one-statement save is P4-D7b 7b-4). The queries that span documents do not shard by document id: the document list ("owner or has a grant"), the `document_access` lookup by user, and the sessions. They move to stores keyed by user: the list projection below, and sessions with identity.
  - **The list projection** (CQRS for the list and search side only, P6-D6): first a projection updated in the same transaction; once documents are sharded it becomes a read model keyed by user, fed by events. The body, version, join and `access/me` stay on the write model.
  - **Real-time extracted as the first service** (P6-D6 and its amendment: it writes no data and owns no table, its effects are already best-effort, ADR 0011; it reads sessions and document levels through a few synchronous lookups), on Redis 7 sharded pub/sub (the sharded adapter); Redis Cluster alone does not spread classic pub/sub, which reaches every node. This needs, before extraction, the outbox in the save transaction, event ids, a broker and request tracing (P6-D6).
  - **History to object storage**, keeping the revision metadata in Postgres (assumption: the shape is not decided).
- **Rough cost:** about 64 units, about $9,400 per month (assumption, scaled from Stage 2 with the load rows: 30 units for API replicas, 20 for the Postgres shards at 2,000 writes/s per unit, 8 for Redis at about 50,000 messages/s per node, 5 for the real-time service, 1 for monitoring). Not priced, and likely larger than the compute: 20-40 TB per year of history in object storage, the broker, the load balancers and data transfer (800 MB/s of ingress at peak). WorkOS $0 at 1M MAU, exactly at the free limit (P2-E1).

## Stage 4: 1M (1,000,000 concurrent users, extrapolated)

Order of magnitude only (P6-D5 Tradeoff).

- **Break point:** full-text saves. 400,000 writes/s x 20 KB is 8 GB/s of ingress; most of each save repeats text the server already has (assumption: a typist changes a few characters between autosaves of a 20 KB document, ADR 0006). Plus 1.5M sockets and up to 4M published delta messages/s (assumptions, extrapolated). Saving the whole document on every PUT (ADR 0006) cannot be stored or moved at this rate.
- **Architectural change:**
  - Persist operations instead of full text: a CRDT or OT model, which brings its own operation log and so **reopens Event Sourcing** (P6-D6 "Revisit when"). The 409 metric `doc_save_conflicts_total` (P4-D4) is the other path to the same move.
  - More shards of the Stage 3 split, by document id.
  - Multi-region (assumption: at this scale users are spread across regions and latency matters); it reopens the market and SLA decisions, since serving several regions is a deployment shape ADR 0002 does not cover (P2-D5).
- **Rough cost:** about 640 units, about $94,000 per month (assumption: 10x Stage 3, order of magnitude only, compute only). Not priced, and likely to dominate: 8 GB/s of ingress and the fan-out egress to 1.5M sockets, 200-400 TB per year of history (P4-D4 4a scaled, assumption), cross-region transfer. WorkOS about $22,500 per month (P2-E1 list price: 10M MAU is 9M above the free million, 9 x $2,500; assumption: the list price applies linearly, while at this scale a negotiated contract is likely).

## What this roadmap does not claim

- No stage beyond the MVP has been load tested, and the MVP measurement used compressible content; the break points are where the sizing math and the log's own thresholds say the limit is, not where it was observed.
- The unit counts are guesses for scale, priced on one instance type, compute only; a real provider's prices replace them (P6-D5 "Revisit when").
- The history figures are an upper bound until a retention policy is decided (P4-D4 "Revisit when"); the backup dates depend on the assumed 1 TB disk.
