# ADR 0004: WorkOS proves identity; our own opaque session authorizes every request

- **Status:** accepted (2e, 2026-11-16). It replaced the custom login of Phase 2a-2d (P2-D2, superseded); the credential form (an opaque server session) was kept. In place today.
- **Date of the decision:** Phase 2 (P2-D2, P2-D2b, 2026-11-12); sub-phase 2e (P2-E1 to P2-E13, 2026-11-16). This record was written in Phase 6 (2026-11-24) from the decision log.
- **Source in the log (`architecture-decisions.md`):** P2-D2 (superseded, kept as history), P2-D2b, P2-E1, P2-E2, P2-E4, P2-E6, P2-E8, P2-E9, P2-E13, P2-S5 A1 (login rate limit), P2-S10 (no SDK); P2-E7, P2-E11, P2-E12 as the rejected user-import path. The test double for WorkOS (P2-E3) is in ADR 0013.

## Context
- **Real context, as recorded:** a course requirement first, then a technical reason.
  - Phase 2's worksheet asked for registration, login and per-user ownership, and for a choice between building and buying off-the-shelf capabilities. The first choice (P2-D2, 2026-11-12) was **custom** auth: own `users` and `sessions` tables, scrypt from `node:crypto`. Recorded reasons: NFR1 (login p95 < 200 ms) met with margin, no SLA factor, offline-testable, and it "fits the course goal".
  - Four days later the architect **reopened** it (2e): Google sign-in was wanted, and password security should be handled by a managed provider, not by us. The switch was made while few components depended on auth (`requireUser`, the socket handshake, `join`, logout, the session sweep), before Phases 3 and 4 added more.
- **The architect's reason for the shape of the integration (P2-E1):** "The system is collaborative and live, so logout must revoke the session immediately and also close the user's socket connection, without waiting for a token to expire."
- **Market:** B2C (ADR 0002), so cost per MAU matters. WorkOS is free up to 1,000,000 MAU; the sized scenario peaks at exactly 1,000,000 MAU in month 12, so year 1 costs $0. Auth0 on the same ramp was costed at about $119,000-179,000 (P2-D2).
- **There were no real users** at the cutover (architect, 2026-11-16), so the planned import of existing users protected nothing (P2-E13).

## Decision
- **WorkOS AuthKit (hosted sign-in page) proves who the user is:** email and password, or Google. The browser goes to WorkOS and comes back to our callback (P2-E1).
- **Our own opaque session authorizes every request** (P2-E1, kept from P2-D2): on the callback, `src/infrastructure/auth-service.js` exchanges the one-time code with WorkOS on the server, maps the WorkOS user to our `users` row, and creates a session: a random 32-byte token in the `HttpOnly; SameSite=Lax` cookie `sid`, only its SHA-256 hash stored in `sessions`, a 7-day expiry. **WorkOS tokens never authorize our requests.**
- **Logout revokes at once** (C7): our session row is deleted, the session's sockets are disconnected on every replica, and the browser is sent to WorkOS's logout URL so a shared computer does not sign the previous user straight back in (P2-E8).
- **Routes (P2-E9, C11-C14):** `GET /api/auth/login[?provider=google]` (302 to WorkOS, a short-lived state cookie against login forgery), `GET /api/auth/callback?code&state`, `POST /api/auth/logout`, `GET /api/auth/me` (`src/web/http/routes/auth.js`). The old `POST /api/auth/register` and `POST /api/auth/login` are removed (C11).
- **Security rules (P2-D2b):** 401 before any validation; the status order 401 -> 503 (session lookup failed) -> 401 (no valid session) -> the rest, so a database outage never looks like a logout; `SameSite=Lax` plus JSON-only writes against CSRF; 404, not 403, for a document the caller may not see.
- **Brute force (P2-S5 A1, updated in 2e):** nginx `limit_req`, 10 requests/s per client address with a burst of 50, on `/api/auth/login` and `/api/auth/callback`, on the main path and the `/_replica` paths (`nginx/nginx.conf`).
- **NFR1 redefined (P2-E2):** p95 < 200 ms for *our* handling of the callback, excluding the WorkOS code exchange, which gets its own latency histogram.
- **Integration without an SDK (P2-S10):** `src/infrastructure/adapters/workos.js` makes one server-side HTTP call, the code exchange (`POST /user_management/authenticate`), with plain `fetch`. The authorize URL and the logout URL are only built there; the browser is redirected to them. The WorkOS base URL is a setting, so tests point it at a fake.
- **WorkOS is the only login** (P2-E13): data backed up, then wiped; the legacy login, scrypt and `users.password_hash` removed.
- **Go-live gates, not built:** HTTPS with `COOKIE_SECURE` (P2-E4); our own Google OAuth client instead of WorkOS's shared staging credentials (P2-E6); reacting to WorkOS-side deletions and revocations (P2-E8, open risk, handled by a README runbook until then).

## Alternatives Considered
Confirmed by the architect on 2026-11-24 (P2-D2, P2-D2b, P2-E1, P2-E2, P2-E4, P2-E8, P2-E13, P2-S5 A1, P2-S10). The user-import option comes from P2-E7, E11 and E12, which stay superseded in the log.
- **Custom auth** (P2-D2, chosen first, superseded). Advantages: NFR1 met with margin, no SLA factor, offline-testable. Disadvantages: every security flaw is ours; no MFA or social login; about 32 h/year of upkeep.
- **Auth0.** Advantages: mature; MFA, social login and breach detection included. Disadvantages: cost explodes on the B2C ramp; a WAN dependency on login; a 0.999 SLA factor; not offline-testable.
- **WorkOS owns the sessions** (sealed-session cookie and short-lived JWT access tokens; our `sessions` table removed; P2-E1 B). Advantages: less code; no database read per request. Disadvantages: logout takes effect only when the access token expires, which breaks immediate revocation; the handshake, the sweep and the logout disconnect need a redesign.
- **Our own login page with WorkOS password APIs behind it** (P2-E1 C). Advantages: the smallest UI change. Disadvantages: no Google sign-in without the redirect flow anyway; we still handle passwords in transit.
- **Stay custom, add an identity interface in Phase 3, swap later** (P2-E1 D). Advantages: no risk now. Disadvantages: no Google sign-in; the switch costs more once Phases 3 and 4 add dependents.
- **JWT in an `HttpOnly` cookie** as the credential form (P2-D2). Advantages: no database hit per request. Disadvantages: logout cannot revoke before expiry without a denylist, which is a database lookup again; a signing key to rotate. A bearer token in `localStorage` was rejected outright (readable by any XSS).
- **Import the existing users into WorkOS** (P2-E7, E11, E12, superseded by P2-E13). Advantages: users and documents survive. Disadvantages: an import script, hash conversion, a rollback flag and two login paths for a release, for users who did not exist.
- **Keep NFR1 end-to-end at 200 ms** (P2-E2). Not achievable with a hosted login and not testable offline.
- **The `@workos-inc/node` SDK** (P2-S10). Advantages: maintained helpers and types. Disadvantages: a dependency for one call and two URL builders, and the fake WorkOS would have to match the SDK's expectations.
- **Build TLS in 2e; react to WorkOS events by polling or webhook in 2e** (P2-E4, P2-E8). Disadvantages: certificates and a public endpoint for a system that only runs locally; a third background job with a cursor to store.

## Consequences
Confirmed by the architect on 2026-11-24 (P2-D2, P2-D2b, P2-E1, P2-E2, P2-E4, P2-E6, P2-E8, P2-E13, P2-S10 L1; P2-S5 A1 was stated by the architect in 2a):
- **Login depends on WorkOS:** a WorkOS outage blocks new logins; existing sessions keep working because our session authorizes requests (P2-E1, see ADR 0002 for the SLA factor).
- **User records live in two places** (our `users` row maps to a WorkOS user id): lock-in, and two stores to keep in step (P2-E1).
- **Two session layers can disagree:** a user deleted or a session revoked in the WorkOS dashboard does not reach our sessions automatically; a runbook step covers it (P2-E8, open risk).
- **About 1 ms per request** for the session lookup (one indexed read), about 400 reads/s at MVP and 4,000/s at 10x (P2-D2).
- **Until go-live,** cookies and codes travel unencrypted on localhost, and Google's consent screen shows WorkOS's name (P2-E4, P2-E6).
- **No fallback login:** there is no rollback to the custom login, and deploying from the README needs a WorkOS environment (P2-E13).
- **NFR1 measures only our part of the login:** a slow WorkOS or Google login fails no test; it shows only in its own histogram (P2-E2).
- **With no SDK, following WorkOS API changes is our job;** only the opt-in staging test warns us (P2-S10 L1).
- **The rate limit** is keyed on the client address, so users behind one shared address share one budget, and an attacker spread over many addresses is not slowed.

**Revisit when**, confirmed by the architect on 2026-11-24 (P2-D2, P2-D2b, P2-E1, P2-E2, P2-E4, P2-E6, P2-E8, P2-E13):
- MAU approaches 1,000,000, or WorkOS pricing changes;
- WorkOS outages show up in login errors, or the WorkOS-call p95 rises above about 1 s, or users complain about login time;
- the market moves to B2B (AuthKit's enterprise SSO fits this pattern), or MFA becomes a requirement;
- session lookups show in database CPU at 10x (then a cache, or a short-lived token plus a refresh token);
- the first non-local deployment (TLS, our own Google client, and a WorkOS webhook become mandatory);
- anyone besides us manages users in WorkOS;
- real users exist before a future identity change (a migration like P2-E7 is needed again), or WorkOS must be replaced (there is no fallback login).
