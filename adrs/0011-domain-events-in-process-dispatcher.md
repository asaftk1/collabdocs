# ADR 0011: Domain events collected on the aggregate, consumed by an in-process dispatcher after the commit, no outbox

- **Status:** accepted (events emitted in Phase 4; consumed since Phase 5). In place today.
- **Date of the decision:** Phase 4 (P4-D6, 2026-11-19); Phase 5 (P5-D4, 2026-11-22, with its amendment, note and measurement). This record was written in Phase 6 (2026-11-24) from the decision log.
- **Source in the log (`architecture-decisions.md`):** P4-D6 (6a-6d), P5-D4 (C2, h1, no phantom events, the effect-error change, no outbox, P4-D5 5a kept). All fields were confirmed by the architect when they were made; nothing here is DRAFT. The use cases that call the dispatcher are ADR 0012; the transport that carries `saved` and the disconnects is ADR 0005.

## Context
- **Real context, as recorded:** a course requirement in two steps. The Phase 4 worksheet asked for domain events emitted for material actions (created, edited, shared, rolled back), but not consumed (P4-FR5). The Phase 5 worksheet asked that they be consumed, so that side effects happen because of an event, not because a handler remembered to call them (P5-FR5, P5-AC5). The mechanism was chosen for technical reasons.
- **The effects that existed before Phase 5 were all live notifications:** the `saved` broadcast after a save or restore (ADR 0006), and the disconnects after a level change, a removal or a delete (ADR 0005). Each already had a repair if it was missed: the client resyncs on its next mismatched delta (R2), and the access sweep catches a missed disconnect within 60 s.
- **The domain may not use a clock, randomness, I/O or `node:crypto`** (ADR 0008), so events cannot carry a hash or an id generated inside the domain.
- **Performance ranks first:** the save path must not gain I/O.
- **A domain method decides before the database write,** and a write can still fail (a 409 race, a storage outage); an effect for a write that did not happen would be a "phantom".

## Decision
- **Emission (P4-D6 6a, 6c):** the `Document` aggregate collects events in a private list; a method that succeeds appends its event, a refusal appends nothing; `pullEvents()` returns and clears the list. Events are frozen plain objects: `type`, `docId`, `actorId`, `occurredAt` (the `now` passed in) and small values (version, level, revision numbers, `removedBy`). **Ids only:** no text, no title, no email. No event id.
- **Seven events (P4-D6 6b):** `DocumentCreated`, `DocumentSaved`, `CollaboratorAdded`, `CollaboratorLevelChanged`, `CollaboratorRemoved`, `DocumentRestored`, `DocumentDeleted`. Live `edit` deltas are not events.
- **Consumption (P5-D4, C2):** one in-process dispatcher in `src/application/dispatcher.js`, `dispatch(events, context)`, injected into the use cases as a function. One map from event type to effect:

  | Event | Effect |
  |---|---|
  | `DocumentSaved` | broadcast `saved { docId, version, hash }` |
  | `DocumentRestored` | broadcast `saved { docId, version, hash, restored: true }` |
  | `CollaboratorLevelChanged`, `CollaboratorRemoved` | `disconnectFromDoc(docId, userId)` |
  | `DocumentDeleted` | `disconnectFromDoc(docId)` (everyone) |
  | `DocumentCreated`, `CollaboratorAdded` | none |

  Effects with no event behind them stay outside the map: the session and access sweeps, logout's `disconnectSession`, the conflict metric and the HTTP metrics.
- **No phantom events:** a use case pulls and dispatches only after its awaited write resolved successfully (after `saveContent` returns the row, after `changeAccess` commits, after `delete` returns true). If the write throws or returns null, the aggregate and its events are dropped.
- **The `saved` hash from the write result (h1):** the use case passes the stored row as `context`, and the handler computes `sha256(content)` with `node:crypto`; events stay ids-only.
- **An effect error never turns a committed write into an error answer** (a deliberate behaviour change from Phase 4, where a synchronous throw answered 503): the dispatcher catches each handler's error, logs it, and counts it as `app_errors_total{kind="unhandled"}`; the save still answers 200, the delete 204.
- **No outbox:** dispatch runs synchronously in the process, fire-and-forget, after the commit. **P4-D5 5a is kept:** one port call is the transaction boundary; use cases never open transactions.
- **Measured:** paired write p95, Phase 4 as built vs Phase 5 as built, one session, 3 + 3 alternating: 0.98x at 100 writes/s, 1.01x at 400 writes/s (within noise).

## Alternatives Considered
All confirmed by the architect when the decisions were made.
- **A global emitter** (`DomainEvents.raise`) (P4-D6 6a ii). Hidden shared state that every test must reset.
- **Methods return their events** (6a iii). Explicit, but clutters every return value, and a caller can silently drop them.
- **Events that carry the content** (6c ii). No read for a consumer, but about 20 KB per event (about 4 MB/s at MVP) and document text, and with emails personal data, in any future log or queue.
- **One generic `AccessChanged` event; a separate `RevisionRecorded`; "Edited" as the name** (6b). Consumers decode what happened; duplicated information; a clash with live typing.
- **Direct calls after the commit in each use case** (P5-D4 C1). The simplest, but the mapping repeated in six use cases, each depending on the real-time port, and no single place to test P5-AC5.
- **A publisher port with an adapter** (C3). Ready for out-of-process delivery, but a port, contract and adapter for one implementation, and out-of-process delivery would also need an outbox.
- **An outbox now.** A reliable effect after a crash, at the cost of a write in every save transaction and a relay process; not needed while every effect is best-effort with a repair.
- **A hash computed in the adapter, or in the event** (h2, h3). Changes the port, its contract and both implementations; or breaks ids-only events and the domain's ban on `crypto`.
- **A unit-of-work port, or a revision insert from a `DocumentSaved` handler** (instead of 5a). A pooled connection held across application code; or history lost on a crash between two writes unless there is an outbox.

## Consequences
All confirmed by the architect when the decisions were made.
- **Effects are best-effort:** if the process crashes after the commit, the `saved` broadcast or the disconnect is lost. Nothing retries it; R2 and the access sweep repair it.
- **Effects are local to the process:** cross-replica delivery depends on the Redis fan-out (ADR 0005).
- **Events are not self-contained and have no id:** a consumer that needs the text, the title or an email must read it by id; two identical events cannot be told apart.
- **One more indirection** between a use case and its effect; `node:crypto` in the application layer.
- **The behaviour change:** a save whose broadcast fails answers 200, which is correct for the write but means the failure shows only in the log and in `app_errors_total{kind="unhandled"}`. The effect-error log line carries no `requestId` (accepted).
- **`DocumentCreated` and `CollaboratorAdded` are dispatched to no handler.**
- **A save is still two aggregates in one transaction** (5a kept).

**Revisit when** (confirmed when the decisions were made):
- the first durable consumer appears (notification emails, an audit log, a search index): a publisher port (C3) with an outbox written in the same transaction, and event ids;
- an effect becomes slow enough to delay the request, or needs a retry;
- the map passes about 10 handlers, or a separate team must add handlers without touching the application layer (split the map by module);
- a consumer needs data the events do not carry, often enough that the read per event costs too much;
- events must be kept or replayed (audit, CQRS or Event Sourcing; evaluated in `phase6-analysis.md`): then they need ids, a schema version and storage;
- write p95 roughly doubles in the paired runs.
