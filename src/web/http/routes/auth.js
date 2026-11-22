const crypto = require('node:crypto');
const { ValidationError, UnauthenticatedError } = require('../../../infrastructure/errors');
const { route } = require('../middleware/error-mapper');
const { requireJson } = require('../middleware/require-json');
const { readCookie, readToken, sha256 } = require('../middleware/session');

// ----- WorkOS sign-in (P2-E1, C12, C13; the only login since 2e-3, P2-E13) -----
// POST /api/auth/register and POST /api/auth/login do not exist (C11).
// The browser signs in on WorkOS's hosted page; WorkOS sends it back to the callback with a one-time
// code; the code is exchanged server to server; then OUR session is created exactly as before.
// WorkOS tokens are never used to authorize our requests.
//
// Storage goes through the repositories (src/infrastructure/ports/storage.js); the provider through IdentityProvider
// (src/infrastructure/ports/identity.js). The flow and the rules stay here: the state cookie, the return path, the email
// rule, mapping users by provider id (L3), creating OUR session, every redirect outcome, the login result
// and the provider wait time for the NFR1 metric (P2-E2), and the log lines (with the request ID).

const stateCookie = 'wos_state';
const stateMaxAgeSeconds = 600;
const statePattern = /^[0-9a-f]{32}$/;
// The sign-in options we offer, besides the provider's own page (no `provider` parameter).
const knownProviders = { google: true };
// ASCII only, so JavaScript's and Postgres's lower() always agree (the users.email CHECK).
const emailPattern = /^[A-Za-z0-9.!#$%&'*+/=?^_`{|}~-]+@[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)+$/;

function registerAuthRoutes(app, { storage, users, sessionStore, realtime, identity, sessions, publicOrigin }) {
  const cookieSuffix = sessions.cookieSuffix;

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

  // C12: GET /api/auth/login[?provider=google][&next=<same-origin path>] -> 302 to WorkOS.
  app.get('/api/auth/login', (req, res, next) => {
    const provider = req.query.provider;
    if (provider !== undefined && !knownProviders[provider]) {
      return next(new ValidationError('Unknown provider'));
    }
    const state = crypto.randomBytes(16).toString('hex');
    const nextPath = Buffer.from(safeNext(req.query.next)).toString('base64url');
    res.append(
      'Set-Cookie',
      `${stateCookie}=${state}.${nextPath}; HttpOnly; SameSite=Lax; Path=/api/auth; Max-Age=${stateMaxAgeSeconds}${cookieSuffix}`
    );
    res.redirect(302, identity.authorizationUrl({ provider, state, redirectUri: publicOrigin + '/api/auth/callback' }));
  });

  // C13: GET /api/auth/callback?code&state -> our session cookie and 302 to the return path; on a bad
  // state or code, or when WorkOS fails, 302 to /login.html?error=<reason> with no session; 503 when
  // the database is unavailable. The redirects are outcomes, not errors: they stay here (P3-D3).
  app.get('/api/auth/callback', route(async (req, res) => {
    const log = res.locals.log;
    res.locals.loginResult = 'error'; // until the outcome is known (a thrown storage error stays "error")
    res.append('Set-Cookie', `${stateCookie}=; HttpOnly; SameSite=Lax; Path=/api/auth; Max-Age=0${cookieSuffix}`);
    const fail = (reason, result) => {
      res.locals.loginResult = result;
      res.redirect(302, '/login.html?error=' + reason);
    };
    const { code, state } = req.query;
    const saved = readCookie(req, stateCookie);
    const [savedState, savedNext] = saved ? saved.split('.') : [];
    if (typeof req.query.error === 'string' && typeof code !== 'string') {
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
    // P2-E2: the time spent waiting for the provider is left out of the NFR1 login metric.
    res.locals.workosMs = (res.locals.workosMs || 0) + exchange.durationMs;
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
    await sessionStore.deleteExpiredForUser(userId);
    await sessions.startSession(res, userId, exchange.sessionId);
    res.locals.loginResult = 'success';
    let nextPath = '/';
    try {
      nextPath = safeNext(Buffer.from(savedNext || '', 'base64url').toString('utf8'));
    } catch (err) {
      // keep "/"
    }
    res.redirect(302, nextPath);
  }));

  app.post('/api/auth/logout', requireJson, route(async (req, res) => {
    // The browser cookie is cleared even if the server-side delete fails (then the answer is 503 and
    // the page tells the user that the session may still be valid on the server).
    sessions.clearSessionCookie(res);
    const token = readToken(req);
    let workosSessionId = null;
    if (token) {
      // C7: the session's real-time sockets are closed on every replica (through Redis when it is up).
      realtime.disconnectSession(sha256(token));
      const deleted = await sessionStore.deleteByTokenHash(sha256(token));
      workosSessionId = deleted ? deleted.workosSessionId : null;
    }
    // C14 (P2-E8): the browser goes on to WorkOS's logout URL, which ends the WorkOS session too, so the
    // next "Sign in" asks for credentials again.
    if (workosSessionId) {
      return res.json({ logoutUrl: identity.logoutUrl(workosSessionId, publicOrigin + '/login.html') });
    }
    res.status(204).end();
  }));

  app.get('/api/auth/me', sessions.requireUser, route(async (req, res) => {
    const user = await users.findById(req.userId);
    if (!user) {
      throw new UnauthenticatedError();
    }
    res.json({ id: user.id, email: user.email });
  }));
}

module.exports = { registerAuthRoutes };
