const { route } = require('../middleware/error-mapper');
const { requireJson } = require('../middleware/require-json');
const { readCookie, readToken, sha256 } = require('../middleware/session');

// ----- WorkOS sign-in (P2-E1, C12, C13; the only login since 2e-3, P2-E13) -----
// POST /api/auth/register and POST /api/auth/login do not exist (C11).
// Phase 5 (P5-D1 (a3), P5-D5 amendment C1): each route makes one AuthService call
// (src/infrastructure/auth-service.js)ere is HTTP: the state cookie, th, which holds the flow and its rules and creates OUR session. What
// stays he session cookie, the redirects, and res.locals for the login
// metric (loginResult, and workosMs, the provider wait left out of NFR1, P2-E2).

const stateCookie = 'wos_state';
const stateMaxAgeSeconds = 600;

function registerAuthRoutes(app, { auth, sessions }) {
  const cookieSuffix = sessions.cookieSuffix;

  // C12: GET /api/auth/login[?provider=google][&next=<same-origin path>] -> 302 to WorkOS.
  // Synchronous, as in Phase 4 (not route()): an unexpected throw is a 500 "unhandled", not a storage 503.
  app.get('/api/auth/login', (req, res, next) => {
    let login;
    try {
      login = auth.startLogin({ provider: req.query.provider, next: req.query.next });
    } catch (err) {
      return next(err);
    }
    res.append('Set-Cookie', `${stateCookie}=${login.stateCookieValue}; HttpOnly; SameSite=Lax; Path=/api/auth; Max-Age=${stateMaxAgeSeconds}${cookieSuffix}`);
    res.redirect(302, login.redirectUrl);
  });

  // C13: GET /api/auth/callback?code&state -> our session cookie and 302 to the return path; on a bad
  // state or code, or when WorkOS fails, 302 to /login.html?error=<reason> with no session; 503 when
  // the database is unavailable. The redirects are outcomes, not errors: they stay here (P3-D3).
  app.get('/api/auth/callback', route(async (req, res) => {
    res.locals.loginResult = 'error'; // until the outcome is known (a thrown storage error stays "error")
    res.append('Set-Cookie', `${stateCookie}=; HttpOnly; SameSite=Lax; Path=/api/auth; Max-Age=0${cookieSuffix}`);
    const result = await auth.completeLogin({
      code: req.query.code,
      state: req.query.state,
      error: req.query.error,
      stateCookie: readCookie(req, stateCookie),
      log: res.locals.log,
      onProviderWait: (ms) => {
        res.locals.workosMs = (res.locals.workosMs || 0) + ms;
      }
    });
    if (result.outcome === 'fail') {
      res.locals.loginResult = result.result;
      return res.redirect(302, '/login.html?error=' + result.reason);
    }
    sessions.setSessionCookie(res, result.token, result.maxAgeSeconds);
    res.locals.loginResult = 'success';
    res.redirect(302, result.nextPath);
  }));

  app.post('/api/auth/logout', requireJson, route(async (req, res) => {
    // The browser cookie is cleared even if the server-side delete fails (then the answer is 503 and
    // the page tells the user that the session may still be valid on the server).
    sessions.clearSessionCookie(res);
    const token = readToken(req);
    const result = await auth.logout({ tokenHash: token ? sha256(token) : null });
    if (result) {
      return res.json(result);
    }
    res.status(204).end();
  }));

  app.get('/api/auth/me', sessions.requireUser, route(async (req, res) => {
    res.json(await auth.me({ userId: req.userId }));
  }));
}

module.exports = { registerAuthRoutes };
