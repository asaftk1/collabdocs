const crypto = require('node:crypto');
const { ValidationError, UnauthenticatedError } = require('../../errors');
const { route } = require('../middleware/error-mapper');
const { requireJson } = require('../middleware/require-json');
const { readCookie, readToken, sha256 } = require('../middleware/session');

// ----- WorkOS sign-in (P2-E1, C12, C13; the only login since 2e-3, P2-E13) -----
// POST /api/auth/register and POST /api/auth/login do not exist (C11).
// The browser signs in on WorkOS's hosted page; WorkOS sends it back to the callback with a one-time
// code; the code is exchanged server to server; then OUR session is created exactly as before.
// WorkOS tokens are never used to authorize our requests.
//
// TEMPORARY (3a): these handlers still use the raw pg pool (until 3b), the raw Socket.IO server (until 3c)
// and build WorkOS URLs and read WorkOS responses themselves (until 3d, IdentityProvider).

const stateCookie = 'wos_state';
const stateMaxAgeSeconds = 600;
const statePattern = /^[0-9a-f]{32}$/;
const providers = { google: 'GoogleOAuth' };
// ASCII only, so JavaScript's and Postgres's lower() always agree (the users.email CHECK).
const emailPattern = /^[A-Za-z0-9.!#$%&'*+/=?^_`{|}~-]+@[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)+$/;
// Below nginx's 5 s proxy_read_timeout, so a hung or unreachable WorkOS gives the user the login page with
// "unavailable" instead of an nginx 504 (and nginx does not retry the callback on the other replica).
const workosTimeoutMs = 3000;

function registerAuthRoutes(app, { pool, io, metrics, sessions, workos, publicOrigin }) {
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

  // One WorkOS API call with a timeout; its duration is recorded and added to res.locals.workosMs, so the
  // login histogram can leave it out (P2-E2). Throws on a network error or timeout.
  async function workosCall(res, call, method, apiPath, body) {
    const start = process.hrtime.bigint();
    let outcome = 'error';
    try {
      const response = await fetch(workos.apiUrl + apiPath, {
        method,
        headers: { Authorization: 'Bearer ' + workos.apiKey, 'Content-Type': 'application/json' },
        body: body ? JSON.stringify(body) : undefined,
        signal: AbortSignal.timeout(workosTimeoutMs)
      });
      let parsed = null;
      try {
        parsed = await response.json();
      } catch (err) {
        // not JSON; handled by the caller through the status
      }
      outcome = String(response.status);
      return { status: response.status, json: parsed };
    } finally {
      const ms = Number(process.hrtime.bigint() - start) / 1e6;
      res.locals.workosMs = (res.locals.workosMs || 0) + ms;
      metrics.recordWorkosCall(call, outcome === 'error' ? 'error' : outcome[0] + 'xx', ms / 1000);
    }
  }

  // A claim of the access token WorkOS returned to us over TLS, server to server. It authorizes nothing
  // here: only the WorkOS session id ("sid") is read, to build the logout URL later.
  function tokenClaim(token, claim) {
    try {
      const payload = JSON.parse(Buffer.from(String(token).split('.')[1], 'base64url').toString('utf8'));
      return typeof payload[claim] === 'string' && payload[claim].length <= 200 ? payload[claim] : null;
    } catch (err) {
      return null;
    }
  }

  // L3 as simplified in 2e-3 (W2): by WorkOS id, else a new row. Every row has a WorkOS id, so an email
  // is never used to attach an account. Returns null when the email already belongs to another WorkOS
  // user (account_conflict; users.email is unique).
  async function mapWorkosUser(workosUserId, email) {
    const byId = await pool.query('SELECT id FROM users WHERE workos_user_id = $1', [workosUserId]);
    if (byId.rows.length) {
      return byId.rows[0].id;
    }
    const created = await pool.query(
      'INSERT INTO users (id, email, workos_user_id) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING RETURNING id',
      [crypto.randomUUID(), email, workosUserId]
    );
    if (created.rows.length) {
      return created.rows[0].id;
    }
    // A concurrent first login of the same WorkOS user may have created the row a moment ago.
    const again = await pool.query('SELECT id FROM users WHERE workos_user_id = $1', [workosUserId]);
    return again.rows.length ? again.rows[0].id : null;
  }

  // C12: GET /api/auth/login[?provider=google][&next=<same-origin path>] -> 302 to WorkOS.
  app.get('/api/auth/login', (req, res, next) => {
    const provider = req.query.provider === undefined ? 'authkit' : providers[req.query.provider];
    if (!provider) {
      return next(new ValidationError('Unknown provider'));
    }
    const state = crypto.randomBytes(16).toString('hex');
    const nextPath = Buffer.from(safeNext(req.query.next)).toString('base64url');
    res.append(
      'Set-Cookie',
      `${stateCookie}=${state}.${nextPath}; HttpOnly; SameSite=Lax; Path=/api/auth; Max-Age=${stateMaxAgeSeconds}${cookieSuffix}`
    );
    const query = new URLSearchParams({
      response_type: 'code',
      client_id: workos.clientId,
      redirect_uri: publicOrigin + '/api/auth/callback',
      provider,
      state
    });
    res.redirect(302, workos.apiUrl + '/user_management/authorize?' + query);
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
    await pool.query('SELECT 1');
    let exchange;
    try {
      exchange = await workosCall(res, 'authenticate', 'POST', '/user_management/authenticate', {
        client_id: workos.clientId,
        client_secret: workos.apiKey,
        grant_type: 'authorization_code',
        code
      });
    } catch (err) {
      log.error('WorkOS unreachable', err);
      return fail('unavailable', 'error');
    }
    if (exchange.status >= 400 && exchange.status < 500) {
      return fail('invalid_code', 'invalid');
    }
    const user = exchange.json && exchange.json.user;
    if (exchange.status !== 200 || !user || typeof user.id !== 'string' || typeof user.email !== 'string') {
      log('error', { msg: 'WorkOS answered with an error', status: exchange.status });
      return fail('unavailable', 'error');
    }
    const email = user.email.trim().toLowerCase();
    if (!emailPattern.test(email) || email.length > 254) {
      return fail('unsupported_email', 'rejected'); // ASCII emails only (P2-S5 A3)
    }
    const userId = await mapWorkosUser(user.id, email);
    if (!userId) {
      return fail('account_conflict', 'rejected');
    }
    await pool.query('DELETE FROM sessions WHERE user_id = $1 AND expires_at <= now()', [userId]);
    await sessions.startSession(res, userId, tokenClaim(exchange.json.access_token, 'sid'));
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
      io().in('session:' + sha256(token)).disconnectSockets(true);
      const { rows } = await pool.query('DELETE FROM sessions WHERE token_hash = $1 RETURNING workos_session_id', [sha256(token)]);
      workosSessionId = rows.length ? rows[0].workos_session_id : null;
    }
    // C14 (P2-E8): the browser goes on to WorkOS's logout URL, which ends the WorkOS session too, so the
    // next "Sign in" asks for credentials again.
    if (workosSessionId) {
      const query = new URLSearchParams({ session_id: workosSessionId, return_to: publicOrigin + '/login.html' });
      return res.json({ logoutUrl: workos.apiUrl + '/user_management/sessions/logout?' + query });
    }
    res.status(204).end();
  }));

  app.get('/api/auth/me', sessions.requireUser, route(async (req, res) => {
    const { rows } = await pool.query('SELECT id, email FROM users WHERE id = $1', [req.userId]);
    if (rows.length === 0) {
      throw new UnauthenticatedError();
    }
    res.json({ id: rows[0].id, email: rows[0].email });
  }));
}

module.exports = { registerAuthRoutes };
