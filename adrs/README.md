# Architecture Decision Records

These ADRs are a view of the decision log `architecture-decisions.md`, covering past decisions only (Phases 0-5 and the side tasks), as decided in P6-D3. Each ADR names its source decision ids in its "Source in the log" line. If an ADR and the log disagree, the log wins. The Phase 6 verdicts (CQRS, Event Sourcing, microservices, modular monolith) are in `phase6-analysis.md` and the log, not here.

The structure of this folder is checked by `tests/docs/phase6-adrs.test.js`: file names, the four headings, cited paths, cited decision ids, and that every log decision is either cited by an ADR or listed under "Left out" below.

## Index

The source column is copied from each ADR's "Source in the log" line, which is the authority.

| ADR | Title | Source in the log |
|---|---|---|
| [0001](0001-node-express-vanilla-client.md) | Node + Express backend, vanilla browser client | P0-1, P0-4, P0-8, P0-9. |
| [0002](0002-single-host-compose-stateless-replicas.md) | One Docker Compose host, two stateless replicas behind nginx, sized for a B2C target | D1, D3 (compute side and recovery; the data volume is ADR 0003), D4, Item 2, Item 4, P2-D1, P2-D5, P2-E5; one line from P2-S6 (sessions excluded from backups). |
| [0003](0003-postgresql-atomic-writes.md) | PostgreSQL as the one shared store, every write one atomic statement | D2, D3 (data side: the named volume), Item 8, P3-B; P0-2 as the option it replaced; the write statements of P4-D7b and P4-D5 5c. |
| [0004](0004-workos-identity-own-opaque-session.md) | WorkOS proves identity; our own opaque session authorizes every request | P2-D2 (superseded, kept as history), P2-D2b, P2-E1, P2-E2, P2-E4, P2-E6, P2-E8, P2-E9, P2-E13, P2-S5 A1 (login rate limit), P2-S10 (no SDK); P2-E7, P2-E11, P2-E12 as the rejected user-import path. |
| [0005](0005-socketio-redis-fanout-soft-dependency.md) | Socket.IO for live editing, Redis pub/sub fan-out as a soft dependency | P2-D3, P2-D3c, P2-S7 B1, B2, B5, B6, B10, B11; later changes from P4-D5 (edit right stored at join), P4-D7c (members, server-initiated disconnects), P5-D1 (U14, U15). |
| [0006](0006-conflict-model-and-save-cadence.md) | Conflict model: version/409 detection, live deltas on a matching base, no merge (live model superseded by P2-F1, 2f) | D2b, Item 1, Item 5, P0-5, P0-6, P2-D3b, P2-S3, P2-S7 B3, B4, B7, B8, B9, B13, P4-D4 4e, P4-D7c (R6b-R9 and their amendment). |
| [0007](0007-observability-and-monitoring.md) | Observability: JSON logs with a request ID, health and metrics endpoints, self-hosted Prometheus, Alertmanager and Grafana | D5, Item 3, P2-D4, P2-S8 M1, M2, M5, P3-C (with its as-built note from P3-S1); the metrics added by P2-E2 (WorkOS call histogram), P4-D4 4e and P4-D7b (conflict counter, pool wait) and P5-D4 (kind `unhandled`). |
| [0008](0008-layers-ports-adapters-composition-root.md) | Layers as folders, ports and adapters, one composition root, import rules checked by a test | P3-D1, P3-D2, P3-D3, P3-D5, P3-D6, SRC-D1, P4-D7a, P5-D5. |
| [0009](0009-document-aggregate-and-permissions.md) | The Document aggregate and its permission model (Owner, Editor, Viewer) | P4-D1, P4-D2, P4-D3, P4-D5 (boundary, 5b, 5c, socket path), P4-D7b (plain-data port, list query, schema 005, pool), P4-D7c (routes, status order, error table). |
| [0010](0010-revision-history-as-snapshots.md) | Revision history as full-text snapshots of the replaced text, on a time or change-of-saver trigger | P4-D4 (4a what is recorded, 4b restore, 4c R6b, 4d delete, retention R1), P4-D5 5a (Revision as its own append-only aggregate), P4-D7b 7b-3 and 7b-4 (the `revisions` table, the one-statement save). |
| [0011](0011-domain-events-in-process-dispatcher.md) | Domain events collected on the aggregate, consumed by an in-process dispatcher after the commit, no outbox | P4-D6 (6a-6d), P5-D4 (C2, h1, no phantom events, the effect-error change, no outbox, P4-D5 5a kept). |
| [0012](0012-application-layer-use-cases-dtos-errors.md) | Application layer: one use case per operation, plain DTO mappers, one error table | P5-D1 (with the U14 and U15 amendments), P5-D2, P5-D3 (with amendment B1). |
| [0013](0013-test-strategy-and-frozen-tests.md) | Test strategy: node:test only, in-memory doubles with shared contract tests, a fake WorkOS, prior tests frozen by git | Item 7, P2-S2, P2-E3, P3-A, P3-D4, P3-S2 (the guard), P4-D7d (frozen tests, count floors, the skip ban), P5-D6 (the Phase 4 freeze and the pinned files), P5-D7. |

## Left out

Decisions of Phases 0-5 and the side tasks that no ADR carries, each with the reason (the inventory approved under P6-D3).

| Decision | Reason |
|---|---|
| P0-3 UUID regex | An input check; survives as `src/web/ids.js`, no real alternative |
| P0-7 title fixed after creation | Product scope, not architecture |
| Item 6 Phase 0 data migration (removed) | There was no data, so it shaped nothing |
| Item 9 `backup.sh --check` | Implementation detail of the backup health check |
| 1e operations choices (A1, B1, C1) | Backup operations details, not in an ADR; DRAFT fields kept as recorded |
| P2-S1 delete ownerless rows | A one-off migration on empty data; not carried into an ADR |
| P2-S4 diagram label fix | Documentation |
| P2-S6 items deferred at the end of 2a | Housekeeping; its one material point (sessions excluded from backups) is a line in ADR 0002 |
| P2-S9 verification choices V0-V5 | Process and documentation; not carried into an ADR |
| P2-E10 sub-phase 2e plan | Process; not carried into an ADR |
| P2-S11, P2-S12 (wipe script), P2-S13 | Implementation findings and process; superseded / not carried into an ADR |
| P3-S3 (paired edit-path measurement), P3-S4 | Implementation evidence; the paired-run method is cited in ADR 0013 |
| UI-D1, UI-D2, UI-D3, UI-D4, UI-D5, UI-D6, UI-D7, UI-D8 | Styling with no architectural consequence; recorded in `design-standards.md` |
| DEL-1 Delete button placement | UI placement; the server rule (owner-only delete) is in ADR 0009 |
| P2-F1 Yjs CRDT for concurrent editing (sub-phase 2f) | Built in 2f (2026-12-03). ADR 0006 carries the superseded note; a separate ADR for P2-F1 is not written yet (its Tradeoff and Revisit when are DRAFT, explain-back pending) |
| P2-F3 persist-tick stagger and `ydoc` compaction (sub-phase 2f) | Built in 2f (2026-12-03); to be folded into the P2-F1 ADR when it is written (its Tradeoff and Revisit when are DRAFT, explain-back pending) |
| P2-F2 test-freeze exception for 2f | A test-process decision, not architecture; recorded in the log |

Partial inclusions (the decision is cited, only part of it is carried): P2-S5 (only the login rate limit, ADR 0004), P2-S7, P2-S8, P3-S1 (only the parts named in ADRs 0005 and 0007). These count as cited.
