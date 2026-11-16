// Phase 2 AC1 with WorkOS as the only login (P2-E1, P2-E13, P2-E9 C11-C14, P2-S10 L3 as simplified by W2,
// L4), against the fake WorkOS (P2-E3): account creation on the first login, login, logout with real
// revocation, the login flow's security checks, and the user mapping rule.
const test = require('node:test');
const assert = require('node:assert/strict');
const {
  entry, rawCall, register, login, sessionCookie, randomEmail, fakeCode, setCookieValue, startLogin, callback, workosLogin, retry429
} = require('../helpers/http');

const me = (cookie) => rawCall(entry, 'GET', '/api/auth/me', { cookie });
const logout = (cookie) => rawCall(entry, 'POST', '/api/auth/logout', { cookie, body: {} });
const errorOf = (res) => {
  const location = res.headers.get('location') || '';
  const match = /^\/login\.html\?error=([a-z_]+)$/.exec(location);
  return match ? match[1] : null;
};

test('C12: GET /api/auth/login redirects to WorkOS with our callback (from PUBLIC_ORIGIN), the client id and a state in an HttpOnly cookie', async () => {
  const { res, location, params, stateCookie } = await startLogin(entry);
  assert.equal(res.status, 302);
  assert.match(location, /\/user_management\/authorize\?/);
  assert.equal(params.client_id, 'client_fake');
  assert.equal(params.response_type, 'code');
  assert.equal(params.provider, 'authkit');
  assert.equal(params.redirect_uri, new URL(entry).origin + '/api/auth/callback');
  assert.match(params.state, /^[0-9a-f]{32}$/);
  assert.ok(stateCookie && stateCookie.startsWith('wos_state=' + params.state + '.'), 'the state is also in the cookie');
  const line = res.headers.getSetCookie().find((l) => l.startsWith('wos_state='));
  assert.match(line, /HttpOnly/i);
  assert.match(line, /SameSite=Lax/i);
  assert.match(line, /Path=\/api\/auth/);
  assert.match(line, /Max-Age=600/);
  assert.equal(setCookieValue(res.headers, 'sid'), null, 'no session before the callback');

  const google = await startLogin(entry, '?provider=google');
  assert.equal(google.params.provider, 'GoogleOAuth');
  assert.notEqual(google.params.state, params.state, 'a new state per login');
  assert.equal((await rawCall(entry, 'GET', '/api/auth/login?provider=github')).status, 400);
});

test('C13 + AC1: the first callback creates the account and an HttpOnly SameSite=Lax session; a later login reuses the same account', async () => {
  const email = randomEmail();
  const first = await workosLogin(entry, { email });
  assert.equal(first.res.status, 302);
  assert.equal(first.res.headers.get('location'), '/', 'back to the documents list');
  const line = first.res.headers.getSetCookie().find((l) => l.startsWith('sid='));
  assert.match(line, /^sid=[0-9a-f]{64};/);
  assert.match(line, /HttpOnly/i);
  assert.match(line, /SameSite=Lax/i);
  assert.match(line, /Path=\//);
  assert.match(first.res.headers.getSetCookie().find((l) => l.startsWith('wos_state=')), /Max-Age=0/, 'the state cookie is cleared');
  const who = await me(first.cookie);
  assert.equal(who.status, 200);
  assert.equal(who.body.email, email);

  const second = await workosLogin(entry, { email: email.toUpperCase() });
  assert.ok(second.cookie && second.cookie !== first.cookie, 'a new session token per login');
  assert.deepEqual((await me(second.cookie)).body, who.body, 'the same account (WorkOS id first, emails stored lower-case)');
});

test('C13: the return path survives the WorkOS round trip, and only same-origin paths are followed', async () => {
  const email = randomEmail();
  const kept = await workosLogin(entry, { email }, '?next=' + encodeURIComponent('/doc.html?id=abc'));
  assert.equal(kept.res.headers.get('location'), '/doc.html?id=abc');
  for (const target of ['https://evil.example/', '//evil.example/', '/\\evil.example', 'javascript:alert(1)']) {
    const res = await workosLogin(entry, { email }, '?next=' + encodeURIComponent(target));
    assert.equal(res.res.headers.get('location'), '/', JSON.stringify(target));
  }
});

test('C13 login-flow security: a missing or wrong state, or a code used twice, creates no session', async () => {
  const email = randomEmail();
  const start = await startLogin(entry);
  const code = fakeCode({ email });
  const cases = [
    ['no state cookie', { code, state: start.params.state }],
    ['state does not match the cookie', { code, state: 'f'.repeat(32), stateCookie: start.stateCookie }],
    ['malformed state', { code, state: 'x', stateCookie: start.stateCookie }],
    ['no code', { state: start.params.state, stateCookie: start.stateCookie }],
    ['two state cookies', { code, state: start.params.state, stateCookie: start.stateCookie + '; ' + start.stateCookie }]
  ];
  for (const [name, args] of cases) {
    const res = await callback(entry, args);
    assert.equal(res.status, 302, name);
    assert.equal(errorOf(res), 'invalid_state', name);
    assert.equal(setCookieValue(res.headers, 'sid'), null, name + ': no session');
  }
  const ok = await callback(entry, { code, state: start.params.state, stateCookie: start.stateCookie });
  assert.ok(setCookieValue(ok.headers, 'sid'), 'the right state works');
  const again = await startLogin(entry);
  const replay = await callback(entry, { code, state: again.params.state, stateCookie: again.stateCookie });
  assert.equal(errorOf(replay), 'invalid_code', 'a code works once');
  assert.equal(setCookieValue(replay.headers, 'sid'), null);
  const cancelled = await retry429(() =>
    rawCall(entry, 'GET', '/api/auth/callback?error=access_denied&state=' + again.params.state, { cookie: again.stateCookie })
  );
  assert.equal(errorOf(cancelled), 'cancelled');
});

test('C13: when WorkOS fails, the callback sends the browser to the login page with "unavailable" and no session', async () => {
  for (const status of [500, 503]) {
    const start = await startLogin(entry);
    const res = await callback(entry, { code: 'fail.' + status, state: start.params.state, stateCookie: start.stateCookie });
    assert.equal(errorOf(res), 'unavailable', String(status));
    assert.equal(setCookieValue(res.headers, 'sid'), null);
  }
  const start = await startLogin(entry);
  const refused = await callback(entry, { code: 'fail.400', state: start.params.state, stateCookie: start.stateCookie });
  assert.equal(errorOf(refused), 'invalid_code', 'a 4xx from WorkOS is a bad code, not an outage');
});

test('L3 (W2): an unverified WorkOS email is never matched by email: a new email gets a new account, an existing one is refused', async () => {
  const owner = await register(entry);
  const doc = (await rawCall(entry, 'POST', '/api/docs', { body: { title: 'owned' }, cookie: owner.cookie })).body;

  // Same email as an existing row, unverified, different WorkOS user: no match, no session.
  const squatter = await workosLogin(entry, { email: owner.email, email_verified: false, id: 'user_fake_squatter_' + Date.now() });
  assert.equal(errorOf(squatter.res), 'account_conflict');
  assert.equal(squatter.cookie, null);

  // A new unverified email: a new user row is created (it owns nothing).
  const fresh = randomEmail();
  const unverified = await workosLogin(entry, { email: fresh, email_verified: false });
  assert.ok(unverified.cookie, 'a new account for a new email');
  const who = (await me(unverified.cookie)).body;
  assert.equal(who.email, fresh);
  assert.notEqual(who.id, owner.id);
  assert.deepEqual((await rawCall(entry, 'GET', '/api/docs', { cookie: unverified.cookie })).body, []);
  assert.equal((await rawCall(entry, 'GET', '/api/docs/' + doc.id, { cookie: unverified.cookie })).status, 404);
});

test('L3 (W2): accounts are matched by WorkOS id only: even a verified email of another WorkOS user is refused (no takeover)', async () => {
  const owner = await register(entry);
  const doc = (await rawCall(entry, 'POST', '/api/docs', { body: { title: 'kept' }, cookie: owner.cookie })).body;
  // The fake derives the WorkOS id from the email, so this login is the same WorkOS user: matched by id.
  const sameUser = await workosLogin(entry, { email: owner.email });
  assert.equal((await me(sameUser.cookie)).body.id, owner.id);
  // A different WorkOS user with the same verified email: the row already has a WorkOS id, so no takeover.
  const other = await workosLogin(entry, { email: owner.email, id: 'user_fake_other_' + Date.now() });
  assert.equal(errorOf(other.res), 'account_conflict');
  assert.equal((await rawCall(entry, 'GET', '/api/docs/' + doc.id, { cookie: sameUser.cookie })).status, 200);
});

test('C11: the legacy password endpoints do not exist (WorkOS is the only login)', async () => {
  for (const path of ['/api/auth/register', '/api/auth/login']) {
    // These paths share the nginx auth rate limit with the other tests running in parallel.
    const res = await retry429(() => rawCall(entry, 'POST', path, { body: { email: randomEmail(), password: 'whatever password' } }));
    assert.equal(res.status, 404, path);
    assert.equal(sessionCookie(res.headers), null);
  }
});

test('C14 + AC1: logout revokes the session on the server and returns the WorkOS logout URL; other sessions stay valid', async () => {
  const user = await register(entry);
  const second = await login(entry, user);
  const out = await logout(user.cookie);
  assert.equal(out.status, 200);
  const url = new URL(out.body.logoutUrl);
  assert.equal(url.pathname, '/user_management/sessions/logout');
  assert.match(url.searchParams.get('session_id'), /^session_fake_/);
  assert.equal(url.searchParams.get('return_to'), new URL(entry).origin + '/login.html');
  assert.match(out.headers.get('set-cookie'), /sid=;.*Max-Age=0/i, 'the browser cookie is cleared');
  // A client that kept the old cookie (for example a stolen copy) is rejected: revocation is real.
  const after = await me(user.cookie);
  assert.equal(after.status, 401);
  assert.deepEqual(after.body, { error: 'Authentication required' });
  assert.equal((await rawCall(entry, 'GET', '/api/docs', { cookie: user.cookie })).status, 401);
  assert.equal((await me(second)).status, 200, 'logging out one session does not end the others');
  assert.equal((await logout(user.cookie)).status, 204, 'logout again: nothing left to end, 204');
  assert.equal((await logout(null)).status, 204);
});

test('logout is JSON-only: a cross-site form post cannot log the user out (415, session and cookie untouched)', async () => {
  const user = await register(entry);
  const res = await rawCall(entry, 'POST', '/api/auth/logout', {
    cookie: user.cookie,
    rawBody: '',
    headers: { 'content-type': 'application/x-www-form-urlencoded' }
  });
  assert.equal(res.status, 415);
  assert.equal(res.headers.get('set-cookie'), null);
  assert.equal((await me(user.cookie)).status, 200);
});

test('two sid cookies in one request are rejected (a planted second cookie cannot choose the session)', async () => {
  const a = await register(entry);
  const b = await register(entry);
  const res = await me(a.cookie + '; ' + b.cookie);
  assert.equal(res.status, 401);
  assert.equal((await me('theme=dark; ' + a.cookie)).status, 200, 'other cookies next to one sid are fine');
});

test('emails must be ASCII: a non-ASCII email from WorkOS is refused with "unsupported_email"', async () => {
  const res = await workosLogin(entry, { email: 'ünïcode-' + Date.now() + '@test.example' });
  assert.equal(errorOf(res.res), 'unsupported_email');
  assert.equal(res.cookie, null);
});

test('malformed JSON: 401 first without a session, then a JSON 400 (never an HTML page or a stack trace)', async () => {
  const user = await register(entry);
  const doc = (await rawCall(entry, 'POST', '/api/docs', { body: { title: 'bad json' }, cookie: user.cookie })).body;
  const anonymous = await rawCall(entry, 'PUT', '/api/docs/' + doc.id, { rawBody: '{"content": ' });
  assert.equal(anonymous.status, 401);
  const signedIn = await rawCall(entry, 'PUT', '/api/docs/' + doc.id, { rawBody: '{"content": ', cookie: user.cookie });
  assert.equal(signedIn.status, 400);
  assert.deepEqual(signedIn.body, { error: 'Invalid JSON body' });
});

test('routes match exact paths only: case or trailing-slash variants of the auth endpoints are 404', async () => {
  for (const path of ['/api/auth/login/', '/API/AUTH/LOGIN', '/api/auth/Callback', '/api/auth/callback/']) {
    const res = await retry429(() => rawCall(entry, 'GET', path));
    assert.equal(res.status, 404, path);
  }
  assert.equal((await rawCall(entry, 'POST', '/API/DOCS', { body: {} })).status, 404);
});

test('the session works on every replica (sessions live in Postgres, the app tier stays stateless)', async () => {
  const urls = (process.env.API_URLS || '').split(',').filter(Boolean);
  const user = await register(entry);
  for (const base of urls) {
    assert.equal((await rawCall(base, 'GET', '/api/auth/me', { cookie: user.cookie })).status, 200, base);
  }
});
