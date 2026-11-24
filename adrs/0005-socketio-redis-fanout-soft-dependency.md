# ADR 0005: Socket.IO for live editing, Redis pub/sub fan-out as a soft dependency

- **Status:** accepted (Phase 2, 2b); the join rule widened from owner to member in Phase 4 (P4-D7c), and join and the access sweep moved behind use cases in Phase 5 (P5-D1). In place today.
- **Date of the decision:** Phase 2 (P2-D3, P2-D3c, 2b implementation choices P2-S7). This record was written in Phase 6 (2026-11-24) from the decision log.
- **Source in the log (`architecture-decisions.md`):** P2-D3, P2-D3c, P2-S7 B1, B2, B5, B6, B10, B11; later changes from P4-D5 (edit right stored at join), P4-D7c (members, server-initiated disconnects), P5-D1 (U14, U15). What a client does with an edit (the delta format, R1-R9, the conflict model) is ADR 0006.

## Context
- **Real context:** the technical reason in the log; the architect had no prior familiarity with Socket.IO.
- **Phase 2 asked for live co-editing:** P2-NFR2, an edit typed in one session appears in another within 500 ms; P2-FR2 and AC6, a document's live channel reaches only the people allowed to see it; P2-AC3, an unauthenticated socket is refused.
- **The app tier already had two stateless replicas behind round-robin nginx with passive failover** (ADR 0002). Two people on the same document can be connected to different replicas, so an edit must cross replicas, and any solution that needs sticky sessions would change Phase 1's load balancing.
- **Load (P2-D3):** 400 typists at MVP peak × up to 10 deltas/s = 4,000 messages/s (40,000 at 10x), 100-200 B each, so 0.4-0.8 MB/s (4-8 MB/s at 10x). One Redis node handles about 100,000 messages/s.
- **B2C cost and SLA (ADR 0002):** a component inside the app process adds no SLA factor and no licence; a managed service adds both.

## Decision
- **Mechanism:** Socket.IO with `transports: ['websocket']` (no long-polling, so nginx needs no sticky sessions), in `src/infrastructure/adapters/socketio.js` behind the `RealtimeGateway` port (P3-D2). Rooms: one per document (`doc:<id>`), one per document and user (for `disconnectFromDoc`), and one per session (for logout).
- **Fan-out:** Redis 7 pub/sub through the Socket.IO Redis adapter, no persistence (`src/infrastructure/adapters/redis-fanout.js`). **Redis is a soft dependency:** the apps start without it; the local room emit never waits for the publish; the publisher has no offline queue and a command queue capped at 1,000 (B6); the subscriber keeps its queue and retries (B5); a PING every 2 s with a 2 s timeout detects a hung Redis (B6). Errors are logged at most every 10 s and counted in `realtime_pubsub_errors_total`, with the alert `RealtimeFanoutDegraded` (B11, P2-D4).
- **Late replay after a hung Redis is accepted (B1):** a paused Redis still accepts publishes and runs them on resume, so another replica can receive outage edits late. A client applies a delta only on its exact base text (R1, ADR 0006), so a late delta is never applied wrongly.
- **Authentication of the channel (P2-D3c):** the session cookie on the WebSocket handshake, with the same lookup and status order as HTTP (ADR 0004). The log first described an `Origin` allowlist; as built (recorded in P2-D3c), `src/web/realtime/handlers.js` (`sameOrigin`) accepts the handshake only when the `Origin` host equals the `Host` header, which nginx passes unchanged on the socket paths. On `join { docId }` the server checks access before adding the socket to the room: the owner in Phase 2, any member since Phase 4, through use case U14 `joinDocument` since Phase 5. The edit right is stored on the socket at join, and a Viewer's `edit` messages are dropped (P4-D5); the relay itself loads nothing from the database.
- **Disconnects:** logout disconnects the session's sockets on every replica through Redis (C7); since Phase 4 a level change, a removal, a leave or a delete disconnects the affected sockets on every replica (P4-D7c). A **session sweep** every 60 s per replica (B2) disconnects sockets whose session is gone or expired; since Phase 4 the same timer also re-checks each socket's access (P4-D7c 7c-6, which covers a removal missed while Redis is down), through U15 `checkLiveAccess` since Phase 5. If a sweep's query fails, nobody is disconnected.
- **nginx:** `location /socket.io/` with HTTP/1.1 Upgrade and `proxy_read_timeout` ≥ 60 s; `worker_connections 8192` and `worker_rlimit_nofile 16384` (B10).

## Alternatives Considered
Confirmed by the architect on 2026-11-24 (P2-D3, P2-D3c):
- **Pusher or Ably** (managed). Advantages: a managed SLA and a global edge. Disadvantages: about $588+/year; a 0.999 SLA factor; lock-in; a WAN hop on every edit; not offline-testable.
- **Raw WebSocket (`ws`).** Advantages: a plain protocol; testable with Node's built-in client and no test dependency. Disadvantages: rooms, heartbeats, reconnect, handshake auth and fan-out are ours to build (the worksheet estimated about 40 h).
- **Postgres LISTEN/NOTIFY for fan-out.** Advantages: no new container. Disadvantages: the real-time load lands on the database that holds the writes; NOTIFY serializes at commit, which hurts at 10x.
- **nginx consistent hash on the document id** (no fan-out). Advantages: no new component. Disadvantages: after a failover or recovery, two sessions on one document can land on different replicas and silently stop seeing each other.
- **A token in the handshake query or auth payload.** The query lands in nginx access logs; the payload needs a token readable by JavaScript (XSS exposure). Rejected.
- **A short-lived ticket** (issued by REST, redeemed by the socket). Advantages: works cross-origin. Disadvantages: an extra endpoint and state, not needed while same-origin.

## Consequences
Confirmed by the architect on 2026-11-24 (P2-D3, P2-D3c, P2-S7 B1, B2, B6, B10, B11):
- **Protocol lock-in:** only Socket.IO clients can join; and only same-origin browser clients, because the cookie authenticates the handshake.
- **Redis is one more component to run,** and a single point of failure for *cross-replica* live updates. During a Redis outage, people on different replicas stop seeing each other's typing; saving, REST, new handshakes and same-replica peers keep working (proven by `tests/stack/realtime-redis-degraded.test.js` for a stopped and a paused Redis). The alert makes the degradation visible.
- **Delivery is not "timely or never":** after a hung Redis recovers, a peer may see a burst of old edits or a resync; R1 makes them harmless, it does not prevent them (B1).
- **Revocation on the channel is bounded, not instant, in the missed cases:** a dead session can still receive edits for up to 60 s plus a reconnect; there is no revocation during a database outage (B2).
- **A hang takes up to about 4 s to detect,** and publishes beyond 1,000 queued are dropped (B6).
- **nginx's main config is ours to maintain** (B10).

**Revisit when**, confirmed by the architect on 2026-11-24 (P2-D3, P2-D3c):
- one Redis node passes about 50% CPU (move to the sharded adapter or Redis Cluster);
- the availability target needs a replicated or managed Redis;
- non-browser clients, a native client or a separate origin need the channel;
- `tests/stack/realtime-redis-degraded.test.js` cannot be made to pass (then Redis counts as a hard dependency in the SLA, ADR 0002).
