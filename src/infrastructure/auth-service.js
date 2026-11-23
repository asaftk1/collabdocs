// AuthService (P5-D1 (a3), P5-D5; amendment C1): the WorkOS sign-in flow as one infrastructure service. It
// asks the domain nothing, so it is not a use case. The login state is created in startLogin and verified
// in completeLogin, so that security rule lives in one place. completeLogin also creates OUR session row and
// returns the token and its max age; cookies, redirects and res.locals stay in src/web/http/routes/auth.js.
// WorkOS tokens are never used to authorize our requests (P2-E1). Moved from the Phase 4 auth routes with
// the same rules: the return path, the email rule, mapping users by provider id (L3), the outcome order (C13).
//
// deps: storage ({ ping }), users and sessions (repositories, src/infrastructure/ports/storage.js),
//       identity (IdentityProvider, ports/identity.js), realtime (RealtimeGateway: the logout disconnect),
//       publicOrigin.
const crypto = require('node:crypto');
const { ValidationError, UnauthenticatedError } = require('./errors');

const sessionMaxAgeSeconds = 7 * 24 * 60 * 60; // P2-D2
const statePattern = /^[0-9a-f]{32}$/;
// The sign-in options we offer, besides the provider's own page (no `provider` parameter).
const knownProviders = { google: true };
// ASCII only, so JavaScript's and Postgres's lower() always agree (the users.email CHECK).
const emailPattern = /^[A-Za-z0-9.!#$%&'*+/=?^_`{|}~-]+@[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)+$/;

const sha256 = (text) => crypto.createHash('sha256').update(text).digest('hex');

function createAuthService({ storage, users, sessions, identity, realtime, publicOrigin }) {
  // Only a same-origin return path is accepted (the same rule as the login page's nextPath()).
  function safeNext(value) {
    if (typeof value !== 'string' || !value) {
      return '/';
    }
    try {
      const target = new URL(value, publicOrigin);
      return target.origin === publicOrigin ? target.pathname + target.search + target.hash : '/';
    } catch (err) {
      return '/';
    }
  }

  // L3 as simplified in 2e-3 (W2): by WorkOS id, else a new row. Every row has a WorkOS id, so an email
  // is never used to attach an account. Returns null when the email already belongs to another WorkOS
  // user (account_conflict; users.email is unique).
  async function mapWorkosUser(workosUserId, email) {
    const byId = await users.findByWorkosId(workosUserId);
    if (byId) {
      return byId.id;
    }
    const created = await users.createIfAbsent({ id: crypto.randomUUID(), email, workosUserId });
    if (created) {
      return created;
    }
    // A concurrent first login of the same WorkOS user may have created the row a moment ago.
    const again = await users.findByWorkosId(workosUserId);
    return again ? again.id : null;
  }

  // C12. Returns the value of the state cookie (state "." base64url(return path)) and the provider URL.
  function startLogin({ provider, next }) {
    if (provider !== undefined && !knownProviders[provider]) {
      throw new ValidationError('Unknown provider');
    }
    const state = crypto.randomBytes(16).toString('hex');
    const nextPath = Buffer.from(safeNext(next)).toString('base64url');
    return {
      stateCookieValue: `${state}.${nextPath}`,
      redirectUrl: identity.authorizationUrl({ provider, state, redirectUri: publicOrigin + '/api/auth/callback' })
    };
  }

  // C13. Input: the query's code, state and error, the state cookie value, the request log, and
  // onProviderWait(ms), called as soon as the provider answered (P2-E2: that wait is left out of the NFR1
  // login metric, even when a later step throws). Returns { outcome: 'fail', reason, result } or
  // { outcome: 'success', token, maxAgeSeconds, nextPath }. A storage error is thrown (503).
  async function completeLogin({ code, state, error, stateCookie, log, onProviderWait }) {
    const fail = (reason, result) => ({ outcome: 'fail', reason, result });
    const [savedState, savedNext] = stateCookie ? stateCookie.split('.') : [];
    if (typeof error === 'string' && typeof code !== 'string') {
      return fail('cancelled', 'rejected'); // the user cancelled on WorkOS's page, or WorkOS refused
    }
    if (typeof code !== 'string' || !code || code.length > 512 || typeof state !== 'string' ||
        !statePattern.test(state) || !savedState ||
        !crypto.timingSafeEqual(Buffer.from(state), Buffer.from(savedState.padEnd(32).slice(0, 32)))) {
      return fail('invalid_state', 'invalid');
    }
    // The database first: when it is down the answer is 503 (C13, the status order of P2-D2b), and the
    // one-time code is not spent on a login that could not create a session anyway.
    await storage.ping();
    const exchange = await identity.exchangeCode(code);
    onProviderWait(exchange.durationMs);
    if (!exchange.ok) {
      if (exchange.reason === 'invalid_code') {
        return fail('invalid_code', 'invalid');
      }
      if (exchange.cause && exchange.cause.error) {
        log.error('WorkOS unreachable', exchange.cause.error);
      } else {
        log('error', { msg: 'WorkOS answered with an error', status: exchange.cause && exchange.cause.status });
      }
      return fail('unavailable', 'error');
    }
    const email = exchange.user.email.trim().toLowerCase();
    if (!emailPattern.test(email) || email.length > 254) {
      return fail('unsupported_email', 'rejected'); // ASCII emails only (P2-S5 A3)
    }
    const userId = await mapWorkosUser(exchange.user.id, email);
    if (!userId) {
      return fail('account_conflict', 'rejected');
    }
    await sessions.deleteExpiredForUser(userId);
    // OUR session (P2-D2): a random 32-byte token; only its SHA-256 hash is stored.
    const token = crypto.randomBytes(32).toString('hex');
    await sessions.create({ tokenHash: sha256(token), userId, maxAgeSeconds: sessionMaxAgeSeconds, workosSessionId: exchange.sessionId });
    let nextPath = '/';
    try {
      nextPath = safeNext(Buffer.from(savedNext || '', 'base64url').toString('utf8'));
    } catch (err) {
      // keep "/"
    }
    return { outcome: 'success', token, maxAgeSeconds: sessionMaxAgeSeconds, nextPath };
  }

  // C7, C14. tokenHash null (no or malformed cookie): nothing to end. Returns { logoutUrl } when a WorkOS
  // session is behind ours, else null.
  async function logout({ tokenHash }) {
    if (!tokenHash) {
      return null;
    }
    // C7: the session's real-time sockets are closed on every replica (through Redis when it is up).
    realtime.disconnectSession(tokenHash);
    const deleted = await sessions.deleteByTokenHash(tokenHash);
    // C14 (P2-E8): the browser goes on to WorkOS's logout URL, which ends the WorkOS session too.
    return deleted && deleted.workosSessionId ? { logoutUrl: identity.logoutUrl(deleted.workosSessionId, publicOrigin + '/login.html') } : null;
  }

  // GET /api/auth/me: the signed-in user's id and email.
  async function me({ userId }) {
    const user = await users.findById(userId);
    if (!user) {
      throw new UnauthenticatedError();
    }
    return { id: user.id, email: user.email };
  }

  return { startLogin, completeLogin, logout, me };
}

module.exports = { createAuthService };
