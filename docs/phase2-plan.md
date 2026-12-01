# CollabDocs Phase 2: plan proposal (DRAFT)

**Status: DRAFT for the Software Architect's review. Nothing in this file is a decision.** Every "Recommendation" below is a proposal. An item becomes a decision only after the architect explicitly approves it. It is then moved into `architecture-decisions.md` in the 5-field format, and its Considered, Tradeoff and Revisit-when text becomes final only once the architect confirms they can explain it.

Inputs: the Phase 2 worksheet, `phase1-handoff.md`, `phase1-summary.md`, `phase1-spec.md`, `architecture-decisions.md`, and the code (`server.js`, `public/`, `nginx/nginx.conf`, `docker-compose.yml`, `Dockerfile`, `db/`, `scripts/`, `tests/`).

**Naming note.** Phase 1 and Phase 2 both use FR1-FR4 and NFR1-NFR5 for different requirements. In this file, **FRn/NFRn means Phase 2** and Phase 1 ids carry a prefix: **P1-FR3** (no silent loss on concurrent writes), **P1-NFR4** (10x headroom), and so on.

**Worksheet vs HowToWork.** The worksheet asks for `phase2-decisions.md`, and AC9 names that file. HowToWork overrides decision-file names, so the decisions (including the SLA computation for AC9) go into the Phase 2 section of `architecture-decisions.md`. The AC9 test will read that file.

---

## 0. Base diagram check (as-built Phase 0 + Phase 1)

The diagram in `architecture-decisions.md` was checked against the code. **It matches.** Every component, technology and connection exists as drawn:
- nginx: passive failover (`max_fails=1`, `fail_timeout=10s`, `proxy_next_upstream error timeout`, 2 tries) and the `/_replica/app1|app2` paths.
- `app1` and `app2`: same image, Express 4 on Node 22, with `/healthz` (`SELECT 1`, 1 s timeout), JSON `/metrics`, JSON logs and the `X-Probe` mute.
- PostgreSQL 16 with a `version` column on the `pgdata` named volume.
- The `schema` one-shot service: numbered migrations under `pg_advisory_lock`.
- The `backup` service: hourly dumps, 24 hourly + 7 daily, `--check` healthcheck, `BACKUP_DIR` bind mount.
- `doc.html`: 1 s debounce, 409 banner, `localStorage` draft.

Two small points. Neither is a mismatch in components; both are for your decision:
1. **The nginx label ":80 to HTTP_PORT" reads backwards.** Compose maps host `HTTP_PORT` to container `:80`. Proposed label: "host HTTP_PORT → :80".
2. **The document shape in HowToWork.md omits `version`.** The code returns `{ id, title, content, version, createdAt, updatedAt }`, because D2b added `version`. Phase 2 keeps that shape (section 7).

These points are not shown in the diagram, and none of them is wrong: the nginx and db healthchecks, the pool size (10 per replica), and the fact that nginx also serves the static pages through the app.

---

## 1. Multi-Perspective summary (Majority Voting)

Three independent proposals were generated from the same brief, each with no knowledge of the others:
- **SRE**: performance and resilience.
- **SEC**: product/market and security.
- **OPS**: solo-developer cost, operations and offline testability.

| Question | SRE | SEC | OPS | Majority | Proposed here |
|---|---|---|---|---|---|
| D1 Market | B2C | **B2B SMB** | B2C | B2C (2:1) | B2C |
| D2 Provider | Custom | Custom | Custom | **3:0** | Custom |
| D2 Credential form | JWT in HttpOnly cookie | Opaque server session (PG) | Either (session or JWT cookie) | split | Opaque server session |
| D2 Password hash | bcrypt (async) | scrypt (`node:crypto`) | bcrypt (async) | bcrypt 2:1 | open, see 2.3 |
| D3 Mechanism | Socket.IO | Socket.IO | `ws` (Socket.IO acceptable) | Socket.IO 2:1 | Socket.IO, websocket transport only |
| D3 Cross-replica fan-out | Redis | Redis | Redis (NOTIFY OK at MVP) | **3:0** | Redis |
| D3 Conflict resolution | LWW + version/409 kept | LWW + version/409 kept | LWW + version/409 kept | **3:0** | Same family, renamed and corrected in 3.3: "live apply on matching base, divergence detected, first save wins, second save gets 409" (all three called it "LWW"; the review showed that a naive resync silently loses text, see rules R1-R6 in 3.4a) |
| D3 Save cadence | Decouple: broadcast ~100 ms, persist 2 s | Decouple: broadcast 150-200 ms, persist 2 s | Persist-then-broadcast via REST | decouple 2:1 | Decouple |
| D3 Broadcast payload | Deltas | Deltas | Full content after commit | deltas 2:1 | Deltas |
| D3 Channel auth | Cookie on handshake | Cookie on handshake + Origin check | Cookie on handshake + Origin check | **3:0** | Cookie + Origin check, ownership check on join |
| D4 Monitoring | Custom watcher container | Prometheus + Alertmanager + Grafana | Prometheus + Alertmanager (+ Grafana) | Prometheus 2:1 | Prometheus + Alertmanager + Grafana |
| D5 B2B 99.9% reachable today? | No | No | No | **3:0** | No |

**Where all three agree, and why it is robust:**
- **Custom auth.** It is the only option that is (a) testable offline from a clean checkout, (b) under NFR1 with margin (no WAN redirects), and (c) free of an extra ×0.999 SLA factor.
- **No merge; the version/409 is kept as the persistence guard** (the perspectives called this "LWW"; see 3.3 for the accurate name). One owner per document (FR2, constraint 4) means the peers are the same person's other tabs or devices. True simultaneous typing is rare.
- **Redis** for cross-replica fan-out.
- **B2B's 99.9% is out of reach on one host.**

All three also flagged the same pitfall without prompting: **nginx `proxy_read_timeout 5s` kills every idle WebSocket**.

**Where they disagree, and the deciding argument:**
- **Market.** SEC argues that B2C competes with free Google Docs at about $0-5 ARPU, and that SMB teams pay $8-15/seat with short sales cycles. SRE and OPS argue that B2C is the only market whose SLA the approved single-host architecture meets. See D1.
- **Credential form.** SRE wants a JWT to avoid one DB lookup per request (about 1 ms). SEC wants server sessions because a JWT cannot be revoked on logout. See 2.2.
- **Save cadence.** OPS wants a single write path (simplest, keeps Phase 1 tests). SRE and SEC show it either breaks NFR2 (with a 1-2 s debounce) or the Phase 1 sizing (with a 250 ms throttle). See 3.4.
- **Monitoring.** SRE wants a small custom watcher (fewer containers). SEC and OPS want the standard Prometheus stack (alert rules are declarative and `promtool`-testable; nothing custom to maintain). See D4.

**Unique catches, each raised by only one perspective, adopted into the plan:**
- SRE: in-app `/metrics` cannot see nginx-generated 502/504 when a replica is down.
- SRE: nginx `worker_connections 1024` caps WebSockets at about 500 users.
- SRE: reconnect needs jittered backoff.
- SEC: answer 404 (not 403) for another user's document.
- SEC: never put a token in the WebSocket URL.
- SEC: disconnect sockets on logout.
- OPS: the fan-out test must pin the two clients to *different* replicas, or it passes without any fan-out.

---

## 2. Decisions, in dependency order

Order: **D1 Market → D2 Auth → D3 Real-time → D4 Monitoring → D5 SLA.**
- D1 drives D2, D4 and D5 (worksheet).
- D3's channel auth depends on D2.
- D4 is mostly independent but should know what D3 adds to monitor.
- D5 multiplies the components chosen in D2 and D3, so it goes last.

### Shared assumptions (carried from Phase 1 sizing, open to challenge)

| Quantity | MVP | 10x (NFR4) | Year-1 target |
|---|---|---|---|
| Concurrent users | 1,000 | 10,000 | 100,000 |
| Registered users (10 per concurrent) | 10,000 | 100,000 | 1,000,000 |
| Typing users (20% of concurrent), ×2 at peak | 400 | 4,000 | 40,000 |
| Peak document writes/s at 1 write/s per typist (P1 sizing) | 400 | 4,000 | n/a |
| Document size | 20 KB | 20 KB | 20 KB |

**Proposed year-1 MAU assumption (needs your approval): MAU = registered users.** This is the conservative upper bound. It gives two cost scenarios:
- **S-A, MVP plateau:** 10,000 MAU all year.
- **S-B, linear ramp to the year-1 target:** 10,000 → 1,000,000. Month *m* has MAU = 10,000 + 90,000·(m−1), so the year sums to 6,060,000 MAU-months.

S-A sizes the system (NFR1, NFR4). S-B prices the vendors.

**Proposed year-1 peak concurrent (real-time) assumption:** 1,000 concurrent users at MVP, each with about 1.5 open sessions (tabs or devices), so about 1,500 sockets. 10x is about 15,000 sockets. The 100,000 year-1 goal is a growth target, not a Phase 2 capacity target, same as in Phase 1.

---

### D1. Market hypothesis

**Affects:** D2 (auth features), D4 (monitoring rigor), D5/NFR5 (SLA target).

| | B2C (individuals, freemium) | B2B SMB (teams, self-serve) | B2G (government) |
|---|---|---|---|
| Price point / deal size | $0-5/user/mo; tiny deals, volume-driven | $8-15/seat/mo; $1-10K/yr per team | Large contracts, $100K+ |
| Sales cycle | None (self-serve signup) | Days to weeks, card-based | 6-18 months, procurement |
| Deployment shape | One multi-tenant cloud deployment | One multi-tenant deployment; SSO soon expected | Often on-prem or a sovereign cloud; data residency |
| Compliance posture | Privacy basics (GDPR) | SOC 2 asked for early; SSO/SAML at the first larger deal | FedRAMP or national equivalents, audits |
| SLA target (worksheet) | ~99.5% | ~99.9% | ~99.95%+ |
| Fits the approved single-host architecture? | **Yes**: 99.85% computed (D5) | **No**: 99.85% < 99.9% | **No** |

- **B2C.**
  - Advantages: no sales cycle; self-serve email/password signup is enough (custom auth suffices); the SLA target is met without re-architecture; matches the bursty, high-MAU sizing already approved.
  - Disadvantages: low ARPU, so vendor cost per MAU dominates (an Auth0 ramp would cost $119-179K/yr, see D2); direct competition with free incumbents.
  - Gives up: enterprise identity (SSO/SAML/SCIM), audit and compliance features, and revenue per user.
- **B2B SMB.**
  - Advantages: real revenue per seat; collaborative docs are a team product, so it fits Phase 4 sharing.
  - Disadvantages: the 99.9% target is missed by the current architecture (D5), and closing it needs a second host plus HA Postgres (re-architecture); SSO is requested early, which pulls toward WorkOS.
  - Gives up: Phase 2 simplicity, and an honest "meets SLA" conclusion for AC9.
- **B2G.**
  - Advantages: large contracts.
  - Disadvantages: compliance and on-prem demands one developer cannot credibly meet; hosted SaaS auth is often not allowed.
  - Gives up: everything about speed.

**Recommendation: B2C** (majority 2:1).
- Draft 3-5 sentence justification: *CollabDocs targets individuals (students, writers, freelancers) with a free tier and a low-priced paid tier, so deals are per-user and tiny and there is no sales cycle. One multi-tenant cloud deployment and self-serve email/password signup match that shape. The compliance posture is privacy basics only, with no SOC 2 or FedRAMP. The ~99.5% B2C target is the only one the approved single-host architecture meets (99.85%, see D5), so Phase 2 needs no re-architecture.*
- **Not optimized for:** enterprise identity (SSO/SAML/SCIM) and compliance audits.
- **Dissent (SEC), recorded for your judgement:** B2C ARPU is thin against free incumbents, and B2B SMB is where collaborative-docs revenue is.
- **Draft Revisit when:** paying teams (not individuals) become the main revenue, or a customer asks for SSO, SOC 2 or an SLA above 99.5%. That reopens D2 (WorkOS), D4 and D5 (two architectural changes).

---

### D2. Authentication

**Affects:** FR1, FR2, NFR1, D1; also AC1, AC2, AC4, AC8.

#### 2.1 Provider

**1-year cost** (worksheet price model, linear per MAU above the free tier; real Auth0 plans are tiered, so this is an approximation):

| Option | S-A: 10K MAU plateau | S-B: ramp to 1M MAU | Notes |
|---|---|---|---|
| Auth0 | (10,000−7,500) × 12 = 30,000 billable MAU-months × $0.02-0.03 = **$600-900** | (6,060,000 − 7,500×12) = 5,970,000 × $0.02-0.03 = **$119,400-179,100** | SSO add-on ~$240/mo (+$2,880/yr) not needed for B2C |
| WorkOS | **$0** | **$0** (at the 1M free limit) | Free for AuthKit users; SSO connections are billed per connection (SEC: about $125/mo each, to verify), not needed for B2C |
| Custom (bcrypt or scrypt, own tables) | **≈ $2,400** | **≈ $2,400** | $0 license. Labor assumption: 8 h build + 2 h/mo security upkeep = 32 h × $75/h. Runs on the existing replicas, no new infra. |

**NFR1 math (login p95 < 200 ms at MVP):**
- **Custom.** One hash ≈ 60-80 ms (bcrypt cost 10) or ≈ 50 ms (scrypt N=16384), plus one indexed DB read ≈ 1-2 ms, gives **≈ 70-85 ms server time**.
  - Login rate at MVP: 1,000 concurrent users with 30-minute sessions = 1,000 / 1,800 s ≈ 0.6 logins/s. A ×10 morning burst gives 6 logins/s. At 10x scale it is 60 logins/s.
  - CPU at 60 logins/s: 60 × 70 ms ≈ 4.2 core-seconds per second, against 2 replicas × 4 libuv threads = 8. About 52% utilization, so headroom holds (re-tuning: thread pool size or replicas).
  - Constraint: hashing **must** use the async API. A synchronous hash blocks the event loop for about 70 ms and stalls every WebSocket on that replica (it would also hurt NFR2).
- **Auth0 / WorkOS (hosted login).** A browser redirect to the vendor, a credential post, a redirect back, and a server-side code exchange: 2-3 WAN round trips. That is 300-600 ms end to end. Even if NFR1 is read as "our callback only", the code exchange is a WAN call (≈100-200 ms). NFR1 is hard to defend and impossible to measure offline.

Options:
- **Auth0.**
  - Advantages: mature; MFA and social login; breach detection; the vendor carries the security liability.
  - Disadvantages: cost explodes on the ramp ($119-179K, unaffordable at B2C ARPU); a WAN dependency on login hurts NFR1; another ×0.999 in D5; not testable from a clean checkout without a tenant and secrets.
  - Gives up: cost control and offline testability.
- **WorkOS.**
  - Advantages: $0 at our MAU; SSO/SAML/Directory Sync ready if the market moves to B2B; the vendor carries the security liability.
  - Disadvantages: the same NFR1, SLA (×0.999) and offline-test problems as Auth0; vendor lock-in on user records.
  - Gives up: offline testability and a local login path.
- **Custom (recommended).**
  - Advantages: NFR1 met with ~2x margin and measurable locally; no SLA factor (runs in the app); testable offline (AC1, AC2, AC8); fits the course goal (hands-on DB, cookies, hashing).
  - Disadvantages: every security flaw is ours (storage, enumeration, brute force, CSRF); no MFA or social login; about 32 h/yr of labor.
  - Gives up (the worksheet asks for 2): **(1) managed security** (patching, breach response, breached-password detection); **(2) MFA, social login and SSO** for free.

**Recommendation: Custom** (3:0).
- **Draft Revisit when:** D1 moves to B2B (SSO requested → WorkOS), MFA is required, or a security incident occurs.

#### 2.2 Credential form (what "logged in" means; also drives the channel auth in D3)

- **A. Opaque server session (recommended).**
  - How it works: a random 32-byte token in an `HttpOnly; SameSite=Lax` cookie, with its SHA-256 hash stored in a Postgres `sessions` table and a fixed expiry (proposal: 7 days).
  - Advantages: logout really revokes (AC1); both replicas see the same sessions (stateless app tier kept); a stolen database does not leak usable tokens (only hashes are stored).
  - Disadvantages: one indexed PK read per request, about 1 ms. Load: about 400 extra reads/s at MVP and 4,000 at 10x, which is P1-D2's sized range.
- **B. JWT (signed, stateless) in an HttpOnly cookie.**
  - Advantages: no DB hit per request (<0.1 ms verify).
  - Disadvantages: logout cannot revoke a token before it expires, unless a denylist is added (which is a DB lookup again); a signing-key secret to manage and rotate.
- **C. Bearer token in `localStorage`.**
  - Disadvantages: readable by any XSS. Rejected.

**Recommendation: A.**
- Why: Resilience and correctness of logout are worth about 1 ms. Performance ranks first, but 1 ms against a 200 ms budget is noise.
- Gives up: about 1 ms per request and one extra table to grow and expire.
- **Draft Revisit when:** session lookups show up in DB CPU at 10x (then cache, or move to a short JWT plus a refresh token).

#### 2.3 Password hashing (sub-choice)

- **bcrypt.** The worksheet's named option; npm `bcrypt` is a native addon with async API.
  - Disadvantages: it adds a native dependency to the Alpine image build.
- **scrypt.** Built into `node:crypto`, async, no new dependency (SEC).
  - Disadvantages: deviates from the worksheet wording; each hash uses about 16 MB of memory.

Recommendation: **scrypt**, for the no-new-dependency posture of Phase 1 item 7A. Weak preference; bcrypt is equally valid.

#### 2.4 Related security choices (proposed, need approval)
- Responses:
  - **401** `{ "error": "Authentication required" }` for any missing, invalid or expired session on every document endpoint (AC2).
  - **404** (not 403) for another user's document, so the existence of a document id is not leaked (AC4).
  - A generic **401** "Invalid email or password" on a failed login.
- CSRF: `SameSite=Lax` cookie, plus write endpoints accept only `application/json`.
- **Status order when the database is down** (see 2.5).
- Brute force: nginx `limit_req` on `/api/auth/login` and `/api/auth/register` (one config block). Optional; recommended.
- **Known gap to record: no TLS.** The stack serves plain HTTP, so in a real deployment cookies travel unencrypted. TLS termination at nginx is not in the worksheet. Proposal: record it as a known gap, not build it now.

#### 2.5 Status order on every document request (and the socket handshake)

Sessions live in Postgres and auth runs first, so a database outage must not be reported as "not logged in".

1. **No cookie, or a token with the wrong format → 401** `{ "error": "Authentication required" }`. No database is needed, so a real unauthenticated request still gets 401 during an outage.
2. **The session lookup throws** (connection refused, DNS failure for the stopped container, or the 2 s pool `connectionTimeoutMillis`) → **503** `{ "error": "Storage unavailable" }`. This is the same body Phase 1's handler wrapper already returns.
3. **The lookup succeeds but finds no valid session** (unknown, expired, or logged out) → **401**.
4. Only then: id and body validation (400), the ownership-filtered query (404), the version check (409), and storage errors inside the handler (503).

The socket handshake uses the same order, with `connect_error` codes `"unauthorized"` / `"unavailable"` (3.5).

How `doc.html` tells them apart:
- **401:** the draft is already in `localStorage` (R4). The page redirects to `login.html?next=…`. After login, the Phase 1 draft-restore flow offers the text back.
- **503:** never treated as a logout. The text stays and the draft stays. How the page *presents* a 503 (today an `alert`, with no retry) is a separate UX item for your approval: checklist item 12.

Consequence for AC7: the test's traffic must carry a well-formed cookie for a session created **before** Postgres is stopped. Then every request reaches step 2 and returns 503 (a 5xx). Traffic without a cookie would get 401 (a 4xx) and never fire the rule.

---

### D3. Real-time mechanism and conflict semantics

**Affects:** FR3, NFR2, NFR4; also AC3, AC5, AC6; P1-FR3 and D2b.

#### 3.0 Definition needed first: where does the NFR2 clock start?

**Proposal: from the input event in session A to the textarea update in session B.** This is the user-visible meaning. It rules out tying propagation to the 1 s persistence debounce: the debounce alone is 2x the 500 ms budget. **Needs your approval**, because it drives 3.4.

#### 3.1 Mechanism

- **Pusher / Ably.**
  - Advantages: managed SLA, global edge, no socket capacity planning.
  - Disadvantages: ≈ $49+/mo ($588+/yr); another ×0.999 in D5; vendor lock-in; publishing from our server to the vendor is a WAN hop on every edit; not testable offline from a clean checkout.
  - Gives up: offline testability and $588/yr.
- **Socket.IO** (recommended, with `transports: ['websocket']`).
  - Advantages: rooms (one per document, which is AC6 isolation); handshake middleware (AC3); heartbeats and reconnect built in; official Redis adapter for multi-replica fan-out; $0; no SLA factor (bounded by the app).
  - Disadvantages: its own protocol on top of WebSocket, so a non-Socket.IO client cannot connect (lock-in to the library); **tests need `socket.io-client` as a devDependency**, which revises Phase 1 item 7A ("no test dependencies").
  - Gives up: protocol neutrality and the zero-test-dependency rule.
  - With the websocket-only transport, long-polling is off and **no sticky sessions are needed**, so nginx round-robin stays.
- **Raw WebSocket** (the `ws` library).
  - Advantages: plain protocol; Node 22's built-in `WebSocket` client can drive tests with no test dependency (keeps 7A).
  - Disadvantages: rooms, heartbeats, reconnect, handshake auth and cross-replica fan-out are ours to build. The worksheet says ~40 h; OPS estimates 6-10 h for a minimal receive-only channel. More edge cases.
  - Gives up: build time and battle-tested edge cases.

**Recommendation: Socket.IO, websocket transport only** (2:1). The 7A revision needs your explicit approval.
- **Draft Revisit when:** non-browser clients need the channel, or Socket.IO's per-socket memory limits the replica count at 10x.

#### 3.2 Cross-replica fan-out (two replicas, so an edit received by app1 must reach a peer on app2)

| Option | New containers | MVP load | 10x load | Main risk |
|---|---|---|---|---|
| **Redis 7 pub/sub** via the Socket.IO Redis adapter (recommended) | +1 (no persistence) | ≈ 4,000 msgs/s | ≈ 40,000 msgs/s (one Redis node handles ~100K/s) | New single point of failure for cross-replica delivery |
| Postgres LISTEN/NOTIFY (official Socket.IO Postgres adapter) | 0 | ≈ 4,000 notifies/s | ≈ 40,000/s, on the same DB that holds the writes; NOTIFY serializes at commit | Real-time load on the critical DB; payload ≤ 8,000 bytes (fine for deltas) |
| nginx consistent hash on document id (no fan-out at all) | 0 | n/a | n/a | After a failover or recovery, two sessions on one document can sit on different replicas and **silently stop seeing each other** |

Message rate math (see 3.4): 400 typists × ≤10 broadcasts/s = **4,000 msgs/s** at MVP peak and **40,000/s** at 10x. With ~100-200 B deltas that is 0.4-0.8 MB/s and 4-8 MB/s.

**Recommendation: Redis** (3:0).
- Proposed SLA treatment: a **soft dependency**. If Redis is down, persistence and same-replica peers still work; only cross-replica live updates degrade until Redis returns. D5 shows both the soft and the strict reading.
- **The soft-dependency claim is not automatic. It holds only with these Redis client settings, and only once the test `stack/realtime-redis-degraded.test.js` (6.2) passes:**
  - **Offline queue disabled.** Otherwise publishes are buffered during the outage (memory grows) and stale deltas are replayed on reconnect.
  - **An `error` listener on both the pub and sub clients.** Otherwise a Redis error can crash the replica process.
  - **Startup does not wait for Redis.** The app starts and serves with Redis unreachable and connects in the background with backoff. Compose must not make the apps depend on Redis being healthy. Otherwise Redis becomes a hard dependency at boot.
  - **Local delivery never waits for the publish.** The local room emit happens regardless of the publish outcome.
  - A metric `realtime_pubsub_errors_total` and a Prometheus alert `RealtimeFanoutDegraded`, so the degradation is visible (D4).
- If the test cannot be made to pass, Redis counts strictly in D5 (99.75%, still ≥ B2C's 99.5%).
- **Draft Revisit when:** one Redis node passes about 50% CPU (move to the sharded adapter or Redis Cluster), or the availability target needs a replicated or managed Redis.

#### 3.3 Conflict resolution

Context: FR2 and constraint 4 mean one owner per document, so "peers" are the same user's other tabs and devices. Truly simultaneous typing in two of them is rare. Phase 1's D2b (version/409) names Phase 2 real-time as its revisit trigger, so it is formally revisited here.

- **A. Live apply on matching base; divergence detected; first save wins, second save gets 409 (recommended).** (Earlier drafts called this "LWW live view". That name was wrong: nothing here lets the last writer win silently.)
  - How it works: edits broadcast live as deltas with a base hash. A peer applies a delta only when its own text matches the base and it has no unsaved local input. When two sessions really diverge, neither applies the other's deltas. Each keeps its own text and its autosave. Persistence stays the Phase 1 conditional write: the first PUT wins, and the second gets 409 and the Phase 1 banner and draft flow. The exact client rules are R1-R6 in 3.4a.
  - Advantages: P1-FR3 holds end to end. No locally typed text is ever replaced without the user acting, and no save can use a version its text does not descend from. Phase 1 conflict tests keep their meaning. Smallest change.
  - Disadvantages and gives up:
    1. **Automatic merge.** The losing session merges by hand ("Copy my text", "Reload", paste).
    2. **A consistent live view during a collision.** The two sessions show different text until the user resolves it.
    3. **Spurious 409s.** If both sessions edit within the same ~1 s save window, even one after the other, one can get a 409 although its text already contains the other's edit.
- **B. Pure LWW (drop the required version).**
  - Advantages: simplest.
  - Disadvantages: silent loss, which breaks P1-FR3 and turns Phase 1 AC3 tests from "updated" into "deleted". Rejected.
- **C. CRDT (e.g. Yjs).**
  - Advantages: true merge; distributable.
  - Disadvantages: the stored content becomes a binary CRDT state, which changes the document shape and the version/409 mechanism; 20-40 h of work.
  - Gives up: contract stability. Oversized for single-owner documents.
- **D. OT.**
  - Disadvantages: needs a single sequencer per document across replicas, the most complex option. Rejected.

**Recommendation: A** (3:0). Consistency ranks 4th; Performance and Resilience are served by keeping the hot path simple.
- **Draft Revisit when:** Phase 4 sharing introduces multiple editors per document (collisions become normal, so move to C), or users report overwritten live text.

#### 3.4 Save cadence and broadcast payload

Load math per option (400 typists at MVP peak, 4,000 at 10x; 20 KB documents):

| Option | DB writes/s MVP / 10x | Edit-to-peer p95 (budget 500 ms) | Verdict |
|---|---|---|---|
| Persist every keystroke (~5 keys/s), broadcast after commit | 2,000 / **20,000** (40 / 400 MB/s of full-content writes) | ~50-100 ms | Breaks P1 sizing and NFR4 |
| Persist with 250 ms throttle, broadcast after commit (single path, OPS's shape) | 1,600 / **16,000** | ~300 ms | Breaks P1 sizing (4,000 validated) |
| Persist with 1 s debounce, broadcast after commit (Phase 1 cadence unchanged) | 400 / 4,000 | ≥ 1,000 ms during pauses; **never** while typing continuously | Breaks NFR2 |
| **Decoupled: broadcast deltas throttled to 100 ms over the socket; persist with REST PUT on the existing 1 s debounce** (recommended) | 400 / 4,000 (unchanged from Phase 1) | throttle ≤100 + client→nginx→app ~5-50 + Redis ~1 + app→peer ~5-50 ≈ **110-200 ms** | Meets NFR2 with about 2.5x margin; keeps the P1 write math |

Variant: debounce 2 s (the worksheet's example) halves writes to 200 / 2,000 but changes the Phase 1 UI timing and its tests. **Proposal: keep 1 s.** The debounce no longer affects NFR2, and the 400/s figure is already measured.

Payload:
- **Deltas** `{ from, to, text, base }` (recommended), where **`base` = the hash of the sender's whole text just before the delta** (full SHA-256 of the UTF-8 text, 64 hex characters, the same function on client and server; see "Hash length and collisions" in 3.4a).
- Full content at 4,000 msgs/s × 20 KB = **80 MB/s at MVP** and 800 MB/s at 10x through Redis. Rejected.
- What a peer does with a delta whose base does not match its text is governed by R1-R3 in 3.4a. A resync by GET is allowed **only for a clean session**.

After each successful PUT the server emits `saved { docId, version, hash }` to the room, where `hash` is the hash of the stored content at that version. Without this, the next save of a peer that only *received* edits would get a needless 409. When a peer may adopt that version is governed by R6.

#### 3.4a Client consistency rules (R1-R6)

Per-session state:
- `text`;
- `version` (the stored version the session believes its text descends from);
- `localDirty` (set **only** by local input; cleared when the session's own PUT returns 200 and no input arrived since);
- `diverged`;
- `lineage`: the set of text hashes the session has held since its last own local input or its last own successful save. It grows **only** through remote deltas applied under R1. It is reset to `{hash(text)}` after an own 200 or an adopted version, and emptied on local input.

The rules:
- **R1, applying a remote delta:** apply only if `delta.base == hash(text)` **and** `localDirty == false` **and** `diverged == false`. After applying, add the new hash to `lineage`.
- **R2, resync by GET:** allowed only when `localDirty == false`. A dirty session's text is never replaced by a GET.
- **R3, divergence:** a delta whose base does not match while the session is dirty sets `diverged = true`. The session stops applying remote deltas, shows a small non-blocking notice ("Edited in another tab; checked on save"), and keeps its normal autosave. A delta whose base does not match while the session is clean triggers a resync (R2).
- **R4, draft on every input:** the `localStorage` draft is written on every local input event, not only before each PUT. A 20 KB write costs well under 1 ms. It is removed only after a 200 whose content equals the current text. (Phase 1 wrote the draft only before each PUT.)
- **R5, persistence decides:** the existing conditional PUT is the only arbiter. The first PUT wins; the second gets 409, the Phase 1 banner, and its text stays in the textarea and the draft. After "Reload", the session is clean, not diverged, and adopts the GET's version.
- **R6, adopting `saved{version}`:** a session adopts `saved { version v, hash h }` **only if all three hold:** `localDirty == false`, `diverged == false`, and `h ∈ lineage`. The third condition means the session's current text is exactly the stored text at `v` plus only remote deltas applied on matching bases. In every other case the event is ignored and `version` is left unchanged. A session that ignored it either gets a 409 on its next PUT (if dirty) or resyncs at the next base mismatch (if clean). The session that made the save takes its version from its own PUT response, not from the event.

Why R6 closes the overwrite hole: a PUT succeeds only when its version equals the stored version. A session can hold the stored version only by (a) its own successful save, (b) a GET, or (c) R6. Each of these guarantees that its text equals, or descends from, the stored text at that version. So a successful PUT can never drop stored text the session has not seen.

Invariant: every text a tab shows is in one of three states:
1. **Stored.**
2. **This tab's own unsaved input.** It is in this tab's draft (R4), and in a 409 banner if a save was rejected.
3. **A clean mirror of another session's unsaved input.** That text is in the originating session's draft. The mirroring tab has nothing of its own to lose.

Contract consequence: C9 carries `base` on `edit` and `hash` on `saved`.

**When `diverged` resets (proposed; answers the architect's open point).** `diverged` is cleared **only at a moment when the session knows the stored base of its text exactly**. That happens on exactly two triggers:
1. **The session's own PUT returns 200.** Its text, as sent, is now the stored text at the returned version.
   - `diverged = false`, `version = response.version`, `lineage = {hash(sent text)}`.
   - `localDirty` stays true if input arrived after the PUT was sent; that input is a fresh local edit on top of a known base.
2. **A GET replaces the session's text:** the "Reload (discard mine)" button after a 409, a page load, or an R2 resync of a clean session (including after a socket reconnect).
   - `diverged = false`, `localDirty = false`, `version = GET.version`, `lineage = {hash(GET.content)}`.

R6 adoption is **not** a reset trigger. R6 requires `diverged == false` as one of its conditions, so it can never run while the flag is set; making it a trigger would be circular. While the 409 banner is showing, the session stays diverged with autosave stopped (Phase 1 1B) until the user chooses Reload. "Copy my text" alone changes nothing.

**Hash length and collisions (proposed; answers the architect's open point).**
- **Length: the full SHA-256, 256 bits (64 hex characters)**, for both `base` and `saved.hash`. Earlier drafts proposed truncating to 64 bits.
- Cost of the full length: +48 bytes per message over a 64-bit hash. That is 4,000 msgs/s × 48 B ≈ 0.2 MB/s at MVP and ≈ 2 MB/s at 10x through Redis, small next to the delta traffic.
- Hashing 20 KB costs well under 1 ms (`crypto.subtle.digest` in the browser, `node:crypto` on the server). It runs once per local input event, once per received delta, and once per successful PUT on the server.
- Collision probability, for comparison: R1 and R6 compare against one hash or a small set (`lineage` capped at the 256 most recent entries).
  - A false match with 64 bits is about 256 × 2⁻⁶⁴ ≈ 1.4 × 10⁻¹⁷ per check. At 40,000 checks/s (10x), that is about one expected false match per 57,000 years.
  - With 256 bits it is about 2⁻²⁴⁸ per check: not a practical event.
- **What a collision would do:**
  - In R1, a delta would be applied to a text it was not based on, so a clean session would show garbled text.
  - In R6, a session could adopt a version its text does not descend from, so its next PUT could overwrite stored text. That is a silent loss.
  - Because R6's failure is silent loss, the hash length is chosen so that a collision is not a practical event, instead of building collision handling.
  - **No collision handling is built.** This is stated as an accepted assumption: "SHA-256 collisions do not occur." Nothing else in the design depends on it.
- **Revisit when:** the hash function is changed or truncated for bandwidth reasons. Then a server-side check becomes necessary: PUT also carries the hash of the base text, and the server rejects the PUT with 409 if it does not match the stored content.

**Recommendation: Decoupled, deltas, 100 ms throttle, 1 s persistence debounce** (2:1; OPS dissent: two paths are more complex than one).
- Gives up: a single write path. Live text is ahead of stored text by up to about 1 s, so a crash of *all* sessions loses up to 1 s; the Phase 1 `localStorage` draft still covers the typing tab.
- **Draft Revisit when:** measured NFR2 p95 approaches 500 ms, or the delta/resync rate shows frequent divergence.

#### 3.5 Channel authentication (tied to D2)

- **A. Session cookie on the WebSocket handshake (recommended).** Same-origin, so the browser sends it automatically.
  - On connect, the server validates the session (the same `sessions` lookup as REST) and checks `Origin` against an allowlist (blocks cross-site WebSocket hijacking).
  - On `join(docId)` it checks ownership: room `doc:<id>` only if `owner_id` matches (AC4, AC6).
  - On logout it disconnects that session's sockets on every replica, via Redis.
  - Handshake failures use the same order as REST (2.5):
    - no cookie or a malformed token → `connect_error` with `data.code = "unauthorized"`;
    - session lookup throws (Postgres unreachable) → `data.code = "unavailable"`;
    - session not found or expired → `"unauthorized"`.
  - Socket.IO does **not** reconnect by itself after a middleware rejection. So `doc.html` redirects to login on `"unauthorized"` (draft already saved, R4) and reconnects manually with jittered backoff on `"unavailable"`.
  - During a Postgres outage, connected sockets keep relaying deltas, because relaying needs no database. A `join` returns the ack `{ error: "unavailable" }`.
- **B. Token in the handshake auth payload or query.** The query form lands in nginx access logs, and the payload form needs a token readable by JavaScript (XSS). Rejected.
- **C. Short-lived ticket** (REST issues a one-time ticket, the socket redeems it). Advantages: works cross-origin. Disadvantages: an extra endpoint and state, and not needed while same-origin.

**Recommendation: A** (3:0).
- Gives up: cross-origin clients.
- **Draft Revisit when:** a separate origin or a native client needs the channel.

#### 3.6 Sketch: scaling to 10x (draft for the worksheet's 3-4 sentences)

*At 10x (about 15,000 sockets, 40,000 delta messages/s, 4,000 writes/s) we add stateless app replicas behind nginx. The websocket-only transport needs no stickiness, and each replica holds a few thousand sockets (about 50 KB each). nginx `worker_connections` and file-descriptor limits are raised, since each socket holds two descriptors. Cross-replica fan-out stays on Redis pub/sub, moving to the sharded Redis adapter so each replica receives only the rooms it hosts, while persistence stays at Phase 1's validated 4,000 writes/s on one Postgres with re-tuned pools.*

All of this is re-tuning (counts, limits, adapter configuration), not re-architecture (NFR4).

---

### D4. Monitoring

**Affects:** FR4, NFR3, D1; also AC7.

The NFR3 requirement, made concrete: alert when the 5xx rate ≥ 1% over 1 minute, within 5 minutes. That needs a **rate** (errors ÷ requests over a window), aggregated over both replicas, and something that **watches and notifies**.

- **A. Build basic (worksheet: JSON logs + `/metrics`, manual reading).** $0, 0 containers.
  - Disadvantages: today's counters are lifetime totals and per replica. Nothing computes a 1-minute rate and nothing watches it. NFR3 is met only if a person happens to look, so it fails NFR3 as written.
- **A+. Build basic, extended (SRE).** 60 s sliding-window counters per replica, plus a small custom watcher container that polls both replicas every 15 s, alerts, and serves an `/ops` page. $0, +1 container. Detection ≤ ~75 s.
  - Disadvantages: custom alerting code to own and test; no history or dashboards.
- **B. Sentry.** Free 5K events/mo; $26/mo for 50K. Errors only.
  - Quota math: 1% of 400 req/s = 4 errors/s, so 5,000 events last about **21 minutes** of one spike. 50K lasts about 3.5 hours.
  - No request denominator, so it cannot evaluate "≥ 1%" (NFR3).
  - Our 503s are *handled* responses, not exceptions, so they would need explicit capture.
  - Good stack traces and grouping (better than any other option for AC7 error details).
- **C. Datadog.** ~$15-30/host/mo; 1 host = **$180-360/yr** (APM extra).
  - Advantages: full metrics, monitors and APM; NFR3 is one monitor.
  - Disadvantages: needs an account and API key; **not testable from a clean checkout** (AC7 would rest on a mock); lock-in; cost grows per host at 10x.
- **D. Self-hosted Prometheus + Alertmanager + Grafana (recommended; not in the worksheet list).** $0 license, +3 containers.
  - Prometheus scrapes `app1:3000` and `app2:3000` directly on the Compose network every 15 s. That also closes Phase 1 item 3C's revisit trigger (no more hand-summing).
  - Alert rule: `sum(rate(http_requests_total{status=~"5.."}[1m])) / sum(rate(http_requests_total[1m])) >= 0.01`, `for: 1m`.
  - Detection ≤ 15 s scrape + 1 min window + 1 min `for` + 15 s evaluation ≈ **2.5 min < 5 min** (NFR3).
  - Plus `up == 0` per replica (a replica down, the case nginx hides).
  - Grafana: request, error and latency panels by route and status (AC7). Alertmanager: the firing alert and its notification.
  - Advantages: industry standard; declarative rules unit-testable with `promtool`; fully offline-testable; fits the course goal.
  - Disadvantages: +3 containers to run; monitoring on the same host dies with the host; no stack traces (error *details* stay in the JSON logs).

| | NFR3 (rate ≥1%/1 min, ≤5 min) | AC7 offline-testable | $/yr | Containers | One-person load |
|---|---|---|---|---|---|
| A Basic | ✗ (manual) | ✓ | 0 | 0 | low, but fails NFR3 |
| A+ Basic + watcher | ✓ (~75 s) | ✓ | 0 | +1 | custom code to own |
| B Sentry | ✗ (no denominator) | ✗ | 0-312 | 0 | low |
| C Datadog | ✓ | ✗ | 180-360 | +1 agent | low |
| **D Prometheus stack** | ✓ (~2.5 min) | ✓ | 0 | +3 | medium, standard tooling |

**Recommendation: D** (2:1).
- Why: NFR3 is met by a declarative, testable rule. Team size 1 favors standard over custom (A+). For D1 B2C, a $0 cost and the low-revenue context rule out paying for C.
- **Gives up:** error grouping and stack traces (Sentry's strength), and monitoring that survives host loss.
- Edge-visibility gap (SRE): nginx-generated 502/504 are not in app metrics. Mitigated by `up == 0` and a front-door probe; full edge 5xx counting (nginx log parsing) is deferred.
- **Draft Revisit when:** more than one host (monitoring must live off the app host), a support case needs stack traces (add Sentry for errors only), or the market moves to B2B (paging and on-call).

Metrics contract (needs approval):
- Keep the Phase 1 JSON `GET /metrics` **unchanged**, so Phase 1 observability tests keep their meaning.
- Add **`GET /metrics/prometheus`** (text format via `prom-client`, a new dependency):
  - `http_requests_total{method,route,status}`
  - a request-duration histogram
  - `app_errors_total{kind}`
  - `ws_connections`
  - `auth_logins_total{result}`
  - a login-duration histogram (for NFR1)

---

### D5. Combined SLA

**Affects:** NFR5; also AC9.

Formula: App × DB × Auth × Real-time. Worksheet baselines: app 99.9%, managed PostgreSQL 99.95%, Auth0/WorkOS 99.9%, Pusher/Ably 99.9%. Socket.IO is bounded by the app; components inside the app process count as 1.0. Downtime per year = (1 − A) × 8,760 h.

| Combination | Product | Availability | Downtime/yr | B2C 99.5% (43.8 h) | B2B 99.9% (8.76 h) | B2G 99.95% (4.38 h) |
|---|---|---|---|---|---|---|
| **Recommended: custom auth (1.0) + Socket.IO (1.0); Redis soft** | 0.999 × 0.9995 | **99.85%** | 13.1 h | ✓ | ✗ | ✗ |
| Recommended with Redis counted strictly (0.999) | 0.999 × 0.9995 × 0.999 | 99.75% | 21.9 h | ✓ | ✗ | ✗ |
| WorkOS or Auth0 + Socket.IO | 0.999 × 0.9995 × 0.999 | 99.75% | 21.9 h | ✓ | ✗ | ✗ |
| Auth0 + Pusher | 0.999 × 0.9995 × 0.999 × 0.999 | 99.65% | 30.7 h | ✓ | ✗ | ✗ |

**Draft conclusion for AC9 (if D1 = B2C):** 99.85% (strict reading 99.75%) ≥ 99.5%, so **the target is met**. The 99.85% "Redis soft" figure may be stated only once `stack/realtime-redis-degraded.test.js` passes (3.2). Until then, the 99.75% strict figure is the one to quote.

**Honesty notes, to state in the decision:**
1. The 99.95% DB baseline is for *managed* Postgres. Ours is a self-hosted container on the same host.
2. The two app replicas share one host and one nginx, so they are not independent.

The real ceiling is single-host availability, and these numbers are the worksheet's model, not a measurement.

**Gap analysis (required if D1 ≠ B2C; informative for B2C):** even App × DB alone (99.85%) is below B2B's 99.9%. Two architectural changes close it:
1. **App tier on two hosts or availability zones behind a redundant or managed load balancer.** App availability becomes 1 − (0.001)² ≈ 99.9999%.
2. **Managed Postgres with an HA standby** (≈ 99.99%).

Result: 0.999999 × 0.9999 ≈ **99.99%**, which meets B2B. Note: with an external auth vendor at 0.999, the result drops to 99.89% and **still misses B2B**. That is an extra argument for in-app auth.

**Draft Revisit when:** D1 changes market, or any component moves outside the app process (vendor auth, managed real-time), or measured availability falls below the computed figure.

---

## 3. Interactions with Phase 1

**Two replicas behind nginx, and the real-time channel**
- nginx needs a new `location /socket.io/` with `proxy_http_version 1.1`, the `Upgrade`/`Connection` headers and `proxy_read_timeout` ≥ 60 s. **The current 5 s would drop every idle socket.** The Socket.IO ping interval (25 s) stays below that timeout.
- Raise `worker_connections` (default 1024, about 500 sockets at 2 descriptors each) and `worker_rlimit_nofile`.
- No sticky sessions (websocket-only transport), so round-robin and passive failover stay as approved in P1-D1 and 2B.
- Failover: a crashed replica drops its sockets. Clients reconnect with **jittered backoff** to the surviving replica (nginx retries the handshake), then GET the document to resync. Unsent local text is protected by the Phase 1 `localStorage` draft.
- Per-replica test paths: add `/_replica/app1|app2/socket.io/` so tests can pin the two sessions to *different* replicas. Without that, a fan-out test passes even with no Redis.
  - The known Phase 1 gap (replica addresses swap after a restart-policy restart) also affects this pinning; same workaround.
- Sessions live in Postgres, so a session created through app1 is valid on app2. The existing concurrency test (one PUT per replica) proves this once it carries a cookie.

**Per-replica in-process metrics and monitoring**
- The JSON `/metrics` stays as it is; the Prometheus endpoint is added next to it.
- Prometheus scrapes each replica directly, not through nginx, so it aggregates without the `/_replica` paths. `rate()` handles the counter resets on restart that P1-D5 listed as a weakness.
- `/healthz` and both `/metrics` endpoints stay **unauthenticated**: they are operational, not document endpoints (AC2 covers document endpoints). Proposal: stop exposing `/metrics/prometheus` through nginx, so only the internal network reaches it.
- The `X-Probe` mute keeps working. Prometheus scrapes are on probe paths and are not counted.
- The `backup` service's health still has no alert. Optional: a Prometheus alert on a stale backup needs an exporter, so it is deferred.

**The version/409 mechanism and conflict resolution**
- D2b is revisited and, as proposed, **kept**: the conditional write remains the persistence guard (3.3 A).
- The new `saved { version, hash }` broadcast keeps clean peers' versions current, so 409s should become rarer, not more frequent. A dirty or diverged peer **never** adopts it (R6), so a broadcast can never turn a would-be 409 into a silent overwrite.
- 409 body, banner, "Copy my text" and "Reload" (1B, 5A): unchanged.
- **Draft timing changes (R4):** the draft is written on every input event instead of only before each PUT. Restore and discard (1d) are unchanged.
- **A new diverged state** with a non-blocking notice (R3). It ends with a 200 that includes the session's text, or with a 409 banner followed by Reload.
- The keepalive flush on page leave: same-origin `fetch` with `keepalive` sends the cookie, so it still works. An expired session there gives 401 and the text stays in the draft.

**Postgres down (new interaction: auth now depends on the database)**
- Status order 2.5: no or malformed cookie → 401 without the database; lookup failure → 503; unknown session → 401.
- `/healthz` behaves as in Phase 1 (503 when the database is unreachable). The Prometheus scrape needs no database.
- nginx passes 503 through (`proxy_next_upstream error timeout` does not retry on 503), so no replica is marked down by a database outage. This is the same reasoning as Phase 1.

**Redis down (new component)**
- Behavior: client settings in 3.2, verified by `stack/realtime-redis-degraded.test.js` (6.2).
- During the outage, clean sessions on another replica show stale text. If such a session's user types, R3/R5 apply (409, no silent loss). After recovery, the next base mismatch makes a clean session resync (R2).
- Ownership is enforced inside the same atomic statement: `UPDATE … WHERE id = $1 AND owner_id = $2 AND version = $3`. The follow-up "does it exist?" query is also owner-filtered, so another user's document returns 404 rather than 409.

**Data and backups**
- New migration `002`:
  - a `users` table (`id`, `email` unique and lower-cased, `password_hash`, `created_at`);
  - a `sessions` table (`token_hash` PK, `user_id`, `created_at`, `expires_at`);
  - `documents.owner_id` (NOT NULL, FK) with an index on `(owner_id, updated_at DESC)` for the per-user list.
- **Existing ownerless rows (needs your decision):**
  - (a) the migration deletes them (consistent with item 6: there is no real data; backups exist) (proposed);
  - (b) assign them to a bootstrap user;
  - (c) make `owner_id` nullable (leaves an ownerless class of documents, rejected).
- Backups now contain password hashes and session hashes. `BACKUP_DIR` permissions matter more. Proposal: exclude the `sessions` table from dumps, so a restore logs everyone out instead of reviving old sessions.

**Phase 1 tests**: see section 6.

---

## 4. API contract changes (each needs approval)

Stable: the document shape `{ id, title, content, version, createdAt, updatedAt }` (`ownerId` **not** exposed) and the paths `GET/POST /api/docs` and `GET/PUT /api/docs/:id`.

| # | Change | Proposal |
|---|---|---|
| C1 | Every `/api/docs*` endpoint requires a session cookie | 401 `{ "error": "Authentication required" }`, checked before any validation; **503** `{ "error": "Storage unavailable" }` when the session lookup itself fails (order in 2.5) |
| C2 | `GET /api/docs` | Returns only the caller's documents (same item shape) |
| C3 | `GET/PUT /api/docs/:id` for someone else's document | 404 `{ "error": "Document not found" }` (same as nonexistent) |
| C4 | **New `DELETE /api/docs/:id`** | AC4 says "delete", but no delete endpoint exists. Proposal: add it, owner-only, 204, and 404 for others or missing. Alternative: treat the delete part of AC4 as not applicable. **Your call.** |
| C5 | New `POST /api/auth/register` `{ email, password }` | 201 `{ id, email }` and sets the cookie; 409 if the email exists (an enumeration risk accepted for B2C signup UX; alternative: 202 with a generic message); 400 on weak or invalid input |
| C6 | New `POST /api/auth/login` | 200 `{ id, email }` and sets the cookie; 401 generic on failure |
| C7 | New `POST /api/auth/logout` | 204, deletes the session row, clears the cookie, disconnects that session's sockets |
| C8 | New `GET /api/auth/me` | 200 `{ id, email }` or 401 (the frontend uses it to redirect to `login.html`) |
| C9 | Real-time channel at `/socket.io/` | Handshake: cookie and Origin; otherwise `connect_error` with `data.code` `"unauthorized"` or `"unavailable"` (2.5). Client → server: `join { docId }` (ack ok, `not_found` for not owned, or `unavailable` when the database is down) and `edit { docId, base, from, to, text }`, where `base` is the hash of the sender's text before the delta. Server → client: `edit` (to room members except the sender) and `saved { docId, version, hash }`, where `hash` is the hash of the stored content. Client rules R1-R6 (3.4a) |
| C10 | New `GET /metrics/prometheus` | Text exposition; internal network only |

Frontend: a new `login.html` (register and login). `index.html` and `doc.html` redirect to it on 401. `doc.html` gains the socket client (rules R1-R6: apply remote deltas on matching base, throttle and send local deltas, the diverged notice, adopt `saved` only under R6) and writes its draft on every input (R4). The 409 banner flow is unchanged. Whether a 503 keeps today's `alert` or becomes a quiet "retrying" status is **not** part of this proposal; it is checklist item 12.

---

## 5. Target Phase 2 diagram (DRAFT, on top of the approved base)

Orange = new in Phase 2. Orange dashed border = existing component changed in Phase 2. Blue and green as in the base diagram.

```mermaid
flowchart TB
  user([User])
  operator([Operator])

  subgraph PRES["Presentation layer: browser"]
    login["login.html<br/>register + login<br/>vanilla JS"]
    idx["index.html<br/>own documents list + create<br/>redirect to login on 401"]
    doc["doc.html<br/>textarea editor, 1 s autosave<br/>409 banner, localStorage draft<br/>Socket.IO client: send and apply deltas"]
  end

  subgraph EDGE["Edge layer: Docker Compose, one host"]
    nginx["nginx 1.27<br/>reverse proxy, host HTTP_PORT to :80<br/>passive failover<br/>/socket.io/ WebSocket upgrade, long timeout<br/>/_replica/app1|app2 paths"]
  end

  subgraph APP["Application layer: 2 stateless replicas, Node 22"]
    app1["app1<br/>Express 4: REST API + static files<br/>auth: register, login, logout, sessions<br/>owner check on every document route<br/>Socket.IO server, one room per document<br/>/healthz, /metrics, /metrics/prometheus"]
    app2["app2<br/>same image as app1"]
  end

  subgraph DATA["Data layer"]
    pg[("PostgreSQL 16<br/>documents + owner_id, version<br/>users, sessions<br/>named volume pgdata")]
    redis[("Redis 7<br/>pub/sub only, no persistence<br/>Socket.IO adapter")]
  end

  subgraph OPS["Operations"]
    schema["schema (one-shot)<br/>numbered SQL migrations<br/>advisory lock"]
    backup["backup<br/>hourly pg_dump<br/>24 hourly + 7 daily"]
    dumps[/"BACKUP_DIR<br/>host bind mount"/]
    prom["Prometheus<br/>scrapes both replicas every 15 s<br/>5xx rate rule, replica down rule"]
    am["Alertmanager<br/>alert notification"]
    graf["Grafana<br/>requests, errors, latency dashboards"]
  end

  user --> login
  user --> idx
  user --> doc
  login -- "HTTP: /api/auth/*, sets session cookie" --> nginx
  idx -- "HTTP + cookie: GET/POST /api/docs" --> nginx
  doc -- "HTTP + cookie: GET/PUT /api/docs/:id<br/>PUT requires version, 409 on conflict" --> nginx
  doc -- "WebSocket + cookie: Socket.IO<br/>join, edit deltas, saved" --> nginx
  nginx -- "HTTP and WebSocket, load-balanced" --> app1
  nginx -- "HTTP and WebSocket, load-balanced" --> app2
  app1 -- "SQL via pg pool" --> pg
  app2 -- "SQL via pg pool" --> pg
  app1 -- "publish / subscribe per document room" --> redis
  app2 -- "publish / subscribe per document room" --> redis
  schema -- "SQL DDL at start" --> pg
  backup -- "pg_dump" --> pg
  backup -- "writes dump files" --> dumps
  prom -- "HTTP scrape /metrics/prometheus" --> app1
  prom -- "HTTP scrape /metrics/prometheus" --> app2
  prom -- "firing alerts" --> am
  graf -- "PromQL queries" --> prom
  operator --> graf
  operator --> am

  classDef p0 fill:#e8f0fe,stroke:#4a6fa5,color:#000
  classDef p1 fill:#e6f4ea,stroke:#3b7d4f,color:#000
  classDef p2 fill:#fde8d7,stroke:#c0612b,color:#000
  classDef p2chg fill:#e6f4ea,stroke:#c0612b,stroke-width:3px,stroke-dasharray:6 3,color:#000
  classDef p0chg fill:#e8f0fe,stroke:#c0612b,stroke-width:3px,stroke-dasharray:6 3,color:#000
  class login,redis,prom,am,graf,operator p2
  class nginx,app1,app2,pg p2chg
  class idx,doc p0chg
  class schema,backup,dumps p1
```

Legend:
- **New:** `login.html`, Redis, Prometheus, Alertmanager, Grafana, Operator.
- **Changed:** nginx (WebSocket location, limits, optional login rate limit), app1/app2 (auth, ownership, Socket.IO, Prometheus metrics), Postgres (users, sessions, `owner_id`), `index.html`/`doc.html` (401 redirect, socket client).
- The `schema` service also gains migration `002` (content change only, not marked).

---

## 6. Tests

### 6.1 Updating Phase 1 tests (AC8: "update, do not skip")

Rules:
- No Phase 1 test is skipped or deleted.
- Each modified assertion is listed in a change table in the sub-phase report, marked **"intentional regression: auth"** when the expected behavior changes, so you can review exactly what moved.
- The full `npm test` (api, load, stack) must pass, including from a clean checkout.

Shared change:
- `tests/helpers/http.js` gains a cookie-carrying client: `api(base, { cookie })`.
- A helper `newUser()` registers a fresh random user and returns an authenticated client per replica path (the same cookie works on both, because sessions are in Postgres).
- Each test file uses its own users, so tests stay independent.

| Phase 1 test file | Change |
|---|---|
| `api/crud.test.js` | Authenticated client. "GET list is newest first" now runs on one user's own documents. Assertions otherwise unchanged. |
| `api/concurrency.test.js` | Both racing writers are the same user, via app1 and app2 paths. This also proves sessions are shared across replicas. Assertions unchanged (exactly one 200 and one 409). |
| `api/observability.test.js` | Traffic-generating calls authenticated. Metric-count assertions unchanged. The new Prometheus endpoint gets its own tests (AC7). |
| `api/ui-contract.test.js` | The fake DOM gains a stubbed `fetch` 401 path and a stubbed Socket.IO client. The 16 existing behaviors keep their assertions (debounce still 1 s), with one exception, marked **"intentional regression: R4"**: any assertion that the draft is written only before a PUT changes to "written on every input". New UI tests for R1-R6 are added separately (6.2, AC5). |
| `load/load.test.js` | Each VU registers its own user during warm-up (excluded from measurement). Thresholds unchanged. A login-latency measurement is added (NFR1, below). |
| `stack/persistence.test.js` | Create and edit with a user. Also asserts the user can still log in after `down`/`up`. |
| `stack/failover.test.js` | Requests authenticated. A new case: a socket on a killed replica reconnects to the other and receives edits again. |
| `stack/health.test.js` | Unchanged (`/healthz` stays unauthenticated). |
| `stack/backup.test.js` | Row comparison includes `users`. Asserts `sessions` is excluded from the dump (if approved). |
| `stack/deploy.test.js` | The README smoke step registers and logs in before creating a document. |
| `stack/clean-checkout.test.js` | Unchanged in shape. Runs the updated `test:api` in the clone. |

### 6.2 Outline of the automated tests for the 9 acceptance criteria

| AC | Test (file) | What it proves |
|---|---|---|
| **AC1** Account creation, login, logout | `api/auth.test.js` | Register → 201 + cookie; a duplicate email is rejected; a wrong password → generic 401; login → `/me` 200; logout → 204, then `/me` 401 **with the old cookie** (revocation is real); in a stack test, the stored `password_hash` is not the plaintext and differs for equal passwords (salted). |
| **AC2** Unauthenticated requests rejected, distinguishably | `api/auth-required.test.js` + `stack/auth-db-down.test.js` | Table-driven over every document endpoint (list, create, get, put, delete) × {no cookie, garbage cookie, logged-out cookie}. Every case returns 401 with the exact body, never 400 or 404, even for an invalid id or body (auth runs first). Health and metrics endpoints stay open. **Stack test with Postgres stopped:** a valid, previously issued cookie gets **503** `Storage unavailable` on every endpoint and on the socket handshake (`"unavailable"`); no cookie or a malformed one still gets **401** (`"unauthorized"`). |
| **AC3** Real-time channel rejects unauthenticated connections | `api/realtime-auth.test.js` | A Socket.IO handshake with no cookie, a garbage cookie, a logged-out cookie or a foreign `Origin` gets `connect_error "unauthorized"` and no socket. A valid cookie connects. After logout, the open socket is disconnected. |
| **AC4** No access to another user's documents | `api/ownership.test.js` | Users A and B. B's list has none of A's documents. B's GET, PUT and DELETE of A's document → 404, and A then sees the document unchanged (content and version). B's `join` on A's document → `not_found`, and B receives none of A's edits. |
| **AC5** Peers see edits within NFR2 | `api/realtime.test.js` + `api/ui-consistency.test.js` | One user, two sockets on document X, **pinned to app1 and app2**, plus a run through nginx. 100 edits with the 100 ms throttle, latency measured from send to receive: **p95 < 500 ms**. `saved { version, hash }` arrives after a PUT, and a clean peer's next PUT with that version gets 200, not 409. **R1-R6 in the fake DOM (two page instances wired through a stub channel):** (a) a remote delta on a matching base updates a clean textarea; (b) the concurrent-typing timeline (D3 3.4a): both dirty, the deltas cross, both become diverged, neither textarea changes, and the second PUT gets 409 with a banner and its text in the draft; (c) `saved{6}` reaching a dirty or diverged session **before** its PUT is ignored, the PUT goes out with version 5 and gets 409; the stored content equals the first writer's text; (d) a clean session whose lineage contains `h` adopts `saved{v,h}`; one whose lineage does not contain it ignores it and resyncs at the next mismatch; (e) a GET resync never replaces dirty text; (f) the draft exists after every input event. Mutation checks: drop the `localDirty` condition from R6, and (c) must fail with stored text overwritten; allow GET resync while dirty, and (e) must fail. |
| **AC6** Broadcasts isolated per document | `api/realtime.test.js` | A third socket (same user) on document Y, and a socket of user B, receive **zero** messages during the AC5 run. |
| **AC7** Errors visible through monitoring | `stack/monitoring.test.js` + `promtool test rules` | Unit: `promtool` checks the 5xx-rate rule fires at ≥ 1% for 1 m and not at 0.9%. Integration: stop Postgres to cause real 503s (no test-only fault hook), with traffic carrying a cookie issued **before** the stop, so the auth-first order yields 503 rather than 401 (2.5). The test also asserts that the responses it gets are 503. Then it queries the Prometheus API until `HighErrorRate` is firing and Alertmanager lists it. **Asserts firing within 5 minutes with the production rule settings** (NFR3), and that error counts by route and status are queryable. Plus: stopping a replica fires `ReplicaDown`. |
| **AC8** Phase 1 tests pass with credentials | the whole `npm test` | Section 6.1; the clean-checkout test runs the updated suite. |
| **AC9** Combined SLA computed, with a conclusion | `docs/sla.test.js` | Parses the SLA table in the Phase 2 section of `architecture-decisions.md`, recomputes each product from the factors, checks the stated percentages (±0.01) and that the stated conclusion matches the comparison with the chosen market's target. |

Additional test for the Redis soft-dependency claim (3.2, D5): **`stack/realtime-redis-degraded.test.js`**, on its own isolated stack.
1. **Setup.** One user, document X. Sockets A1 and B1 pinned to app1, A2 pinned to app2, C1 on document Y on app1.
2. **Baseline.** Edits from A1 reach B1 and A2.
3. **`docker compose stop redis`.** A1 sends 50 edits over 5 s. Assertions:
   - B1 receives all 50 (p95 < 500 ms);
   - A2 and C1 receive 0;
   - `/healthz` is 200 on both replicas, and the container restart counts are unchanged;
   - REST GET and PUT return 200;
   - new handshakes succeed on both replicas;
   - replica memory stays flat (no offline queue);
   - `realtime_pubsub_errors_total` increases.
4. **Variant `docker compose pause redis`** (the hung case): the same assertions, plus B1's latency stays at baseline (publishing never blocks local delivery).
5. **Recovery.** Cross-replica delivery to A2 resumes within 10 s, and none of the 50 outage deltas arrives late.
6. **Mutation check.** Make the local emit wait for the publish, and step 3 must fail.

NFR tests beyond the ACs:
- **NFR1:** the load test adds logins at the MVP burst rate (6/s) and asserts login p95 < 200 ms.
- **NFR2:** covered by AC5.
- **NFR3:** covered by AC7's timing.
- **NFR4:** argued by the math in D3 and D4, as in Phase 1. Optionally a report-only real-time load run (1,500 sockets, 4,000 msgs/s).
- **NFR5:** AC9.

Test tooling consequences (need approval):
- `socket.io-client` as a devDependency (revises 7A).
- `promtool` runs from the `prom/prometheus` image, so there is no host install, but an image pull is needed once.

---

## 7. Proposed implementation sub-phases (after plan approval)

Each sub-phase follows the Phase 1 pattern: build, test, report with "Decisions that need your approval" first, and wait for approval before the next.

1. **2a Identity and ownership:** migration 002, auth endpoints, the cookie session, ownership on all document routes, `login.html`, the Phase 1 test updates. Covers AC1, AC2, AC4, AC8 for the api tests.
2. **2b Real-time:** Socket.IO, Redis, the nginx WebSocket location, deltas and `saved`, the `doc.html` socket client. Covers AC3, AC5, AC6, and the failover and reconnect test.
3. **2c Monitoring:** the Prometheus endpoint, Prometheus, Alertmanager, Grafana, the rules and their tests. Covers AC7.
4. **2d Verification and documentation:** the full suite from a clean checkout, the load test with logins (NFR1), the SLA section and its test (AC9), the as-built diagram, the summary and handoff.

Agentic patterns:
- **Plan-then-Execute** and **Multi-Perspective / Majority Voting** (this file).
- **Sequential Pipeline** for 2a → 2d, and for the end-of-phase summary.
- Suggested additions:
  - an **independent security reviewer subagent** on the 2a auth code (adversarial: enumeration, CSRF, session fixation, timing);
  - **mutation checks** on the AC tests, as in Phase 1 (for example, disable the owner filter and AC4 must fail; pin both sockets to one replica with Redis off and AC5 must fail only in the cross-replica case).

---

## 8. What needs your approval (checklist)

1. D1 market (recommended B2C) and the "not optimized for" line.
2. The year-1 MAU assumption (MAU = registered; scenarios S-A and S-B) and the peak-concurrent assumption.
3. D2 provider (custom), credential form (opaque server session), hash (scrypt or bcrypt), and 2.4 (401/404, CSRF, rate limit, TLS recorded as a gap).
4. The NFR2 clock definition (3.0).
5. D3 mechanism (Socket.IO, websocket transport only), fan-out (Redis, soft dependency with the client settings in 3.2), conflict model A under its corrected name, the client rules **R1-R6** including the `saved{version}` adoption rule R6 (3.4a), cadence and payload (decoupled deltas with base hash, 1 s persistence), channel auth (cookie + Origin + ownership on join; handshake codes per 2.5).
6. D4 monitoring (Prometheus + Alertmanager + Grafana) and the metrics contract (JSON `/metrics` kept, `/metrics/prometheus` added).
7. D5 computation method (in-app components = 1.0; Redis soft) and the conclusion.
8. Contract changes C1-C10, especially C4 (add DELETE?) and the C5 duplicate-email response.
9. Ownerless existing rows: delete (a), assign (b) or nullable (c).
10. Test tooling: `socket.io-client` devDependency (revises 7A); `promtool` via the Prometheus image.
11. Base diagram label fix (nginx port direction).
12. **`doc.html` 503 presentation (separate UX item, changes Phase 1 behavior).** Today a failed save shows `alert('Save failed (503)')` with no retry; the draft stays.
    - Option (a): keep the alert.
    - Option (b), proposed: a quiet inline status "Storage unavailable, retrying" with jittered backoff retries of the same PUT and version. It clears on success; a 409 during a retry goes to the normal banner.
    - Either way a 503 is never treated as a logout (2.5). Choosing (b) changes the Phase 1 UI-contract assertion about the alert (marked as an intentional regression).
13. Status order 2.5 (401 / 503 / 401) and its socket equivalents.
14. **`diverged` reset rule** (3.4a): two triggers only, own 200 or a GET-based replace. R6 is not a trigger (circular).
15. **Hash length** (3.4a): full SHA-256 (64 hex), no collision handling, collision-free assumption stated.
