// Abstraction layer: the identity provider interface (P3-D2, 2A-I). Documentation only, no runtime code.
// Implemented by src/infrastructure/adapters/workos.js (production) and tests/fakes/memory-identity.js (unit tests); the
// HTTP fake WorkOS (tests/helpers/fake-workos.js) drives the real adapter in the Docker tests (P2-E3).
//
// The provider proves identity only. The flow and the rules stay in the handlers (src/web/http/routes/auth.js):
// the state cookie, the return path, the email rule, mapping users by provider id (L3), creating OUR
// session. Failures are returned as results, never thrown. The provider writes no log line and never
// touches the request or response: the handler logs (with the request ID) and records the login metric.

/**
 * Why a code exchange failed, so the handler can write the same log line as in Phase 2.
 * Extension of the approved P3-D2 shape (approved in 3d): present only when reason is 'unavailable'.
 * @typedef {{ error: Error } | { status: number }} ExchangeCause
 *   error: the call did not complete (network error or timeout); status: the provider answered with an
 *   error status or without a usable user.
 */

/**
 * @typedef {Object} IdentityProvider
 * @property {(o: { provider: 'google'|undefined, state: string, redirectUri: string }) => string} authorizationUrl
 *   Where the browser signs in. provider is our own name: 'google', or undefined for the provider's own page.
 * @property {(code: string) => Promise<
 *     { ok: true, user: { id: string, email: string }, sessionId: string|null, durationMs: number }
 *   | { ok: false, reason: 'invalid_code', durationMs: number }
 *   | { ok: false, reason: 'unavailable', cause: ExchangeCause, durationMs: number }>} exchangeCode
 *   durationMs: time spent waiting for the provider, on every outcome (NFR1 leaves it out, P2-E2).
 *   sessionId: the provider's session id, for the logout URL (C14); null when it cannot be read.
 * @property {(sessionId: string, returnTo: string) => string} logoutUrl
 */
