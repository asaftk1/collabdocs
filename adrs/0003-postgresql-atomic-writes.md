# ADR 0003: PostgreSQL as the one shared store, every write one atomic statement

- **Status:** accepted (Phase 1); the repository shape changed in Phase 3 (P3-B) and again in Phase 4 (P4-D7b). In place today.
- **Date of the decision:** Phase 1 (D2, D3, Item 8); Phase 3 (P3-B); Phase 4 (P4-D7b, P4-D5 5c). This record was written in Phase 6 (2026-11-24) from the decision log.
- **Source in the log (`architecture-decisions.md`):** D2, D3 (data side: the named volume), Item 8, P3-B; P0-2 as the option it replaced; the write statements of P4-D7b and P4-D5 5c. How a conflicting write is answered (version, 409, banner, draft) is ADR 0006.

## Context
- **Real context:** the technical reason in the log; the architect had no prior familiarity with PostgreSQL.
- **Phase 0 stored one JSON file per document under `data/`** (P0-2): isolated and easy to inspect, but with no safe concurrent access and a risk of partial writes. That was acceptable in a single process.
- **Phase 1 added a second app replica** (ADR 0002). Two processes now write the same documents, and P1-FR3 says concurrent writes must never silently lose content. Files on a shared volume cannot give two processes safe atomic writes.
- **Sizing (Phase 1):** 400 peak writes/s at MVP and 4,000 at 10x (P1-NFR2), about 100 GB in year 1 (P1-NFR4), read p95 under 200 ms (P1-NFR1). Quality ranking: Consistency above Maintainability, so a cache that could go stale had to earn its place.
- **Phase 3 constraint:** the worksheet kept permission rules out of the repository until Phases 4-5, but the PUT had to stay one atomic statement (P3-B).

## Decision
- **Engine:** PostgreSQL, today `postgres:16-alpine` in `docker-compose.yml`, on the named volume `pgdata`; destroying and recreating any container leaves the data in place (D2, D3).
- **No read cache:** no measured need at this scale, an in-process cache would go stale across two replicas, and a shared cache adds invalidation logic and a consistency risk (D2).
- **Schema:** a one-shot `schema` Compose service (`scripts/init-schema.js`) applies the numbered migrations in `db/migrations/` (001-005) under `pg_advisory_lock` before either replica starts (Item 8).
- **Every document write is one atomic statement or one short transaction:**
  - Phase 1-3: a conditional `UPDATE ... WHERE id AND version` (D2b). In Phase 3 the repository took a generic equality condition built by the handler (`updateWhere({ id, ownerId, version }, values)`), so it stayed free of rules and the PUT stayed one round trip (P3-B).
  - Since Phase 4: a plain-data port (`src/infrastructure/ports/storage.js`). `documents.saveContent` is one SQL statement (a CTE in `src/infrastructure/adapters/postgres.js`): the conditional `UPDATE ... WHERE id = $1 AND version = $2`, then the revision rows inserted only from the updated row, so a version mismatch writes nothing at all (P4-D7b 7b-4). Grant changes run in a transaction that starts with `SELECT ... FOR UPDATE` on the document row (P4-D5 5c). The Phase 3 condition methods (`findOne`, `updateWhere`, `deleteWhere`) were removed in 4c and 4d.
- **Connection pool:** `max: 20` per replica (`postgres.js`), sized in P4-D7b.
- **Phase 0 data:** not migrated; there was none worth keeping (D2, Item 6).

## Alternatives Considered
Final (D2, approved in Phase 1):
- **MongoDB.** Advantages: matches the document shape. Disadvantages: the entity is flat, so the engine gives no gain. Rejected.
- **JSON files on a shared volume** (P0-2 carried forward). Disadvantages: not safe with two replicas and does not meet P1-FR3. Rejected.
- **Redis with persistence.** Disadvantages: weaker durability, awkward listing. Rejected.
- **A read cache in front of Postgres.** Rejected for now: no measured need; stale across replicas; invalidation cost (see Decision).

Final (P3-B, confirmed by the architect 2026-11-17), for the shape of the repository:
- **Ownership-aware repository methods** (`updateOwned(userId, ...)`). Advantages: the simplest handlers. Disadvantages: a permission rule inside the repository, against the Phase 3 constraint.
- **Read, then check in the handler, then write by id.** Advantages: the plainest CRUD. Disadvantages: an extra round trip, a check-then-act gap, and the version check is no longer atomic.

Confirmed by the architect on 2026-11-24 (P0-2):
- **One JSON file for everything.** Simpler, but one corrupt write damages every document.

The schema service (Item 8) has no alternatives recorded in the log.

## Consequences
Final (D2 and P3-B Tradeoff, approved; P4-D5 Tradeoff, confirmed 2026-11-19):
- **One more server to run, configure, back up and secure;** the zero-infrastructure simplicity of files is gone (D2).
- **No cache headroom:** if reads outgrow what Postgres serves directly, adding a cache is a new decision (D2).
- **Phase 3 cost (P3-B):** handlers knew storage field names and the version rule (`version: v` in the condition, `v + 1` in the values), and the ownership condition was built in five places. Phase 4 removed this by moving the rules into the domain and the port to plain data, which was P3-B's own revisit trigger (sharing cannot be written as an equality condition).
- **Phase 4 cost (P4-D5):** every save is now a load plus the conditional write: about 800 queries/s at MVP peak and 8,000/s at 10x, instead of P3-B's one round trip. The measured write p95 is about 9-11 ms at 100-400 writes/s (Phase 5 paired runs).
- **Atomicity depends on compare-and-set:** a storage engine without an atomic conditional write would break the PUT and its 409 (P3-B Revisit when, final).

Confirmed by the architect on 2026-11-24 (Item 8):
- One more Compose service, and the apps depend on it completing (Item 8).

**Revisit when** (confirmed by the architect on 2026-11-24; D2 and Item 8):
- measured read latency approaches the NFR1 limit (p95 near 200 ms), or database CPU saturates on reads (a cache or read replicas);
- the data outgrows one node (beyond about 100 GB);
- a requirement for version history appears; *this trigger already fired in Phase 4 (ADR 0010)*;
- a migration tool is adopted, or schema changes must run without a stack restart (Item 8).

**Revisit when** (final, P3-B): a storage technology without an atomic conditional write is considered.
