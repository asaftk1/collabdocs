// Phase 2 AC1: account creation, login and logout with the opaque server session (P2-D2, C5-C8).
const test = require('node:test');
const assert = require('node:assert/strict');
const { entry, rawCall, register, sessionCookie, randomEmail, testPassword } = require('../helpers/http');

const me = (cookie) => rawCall(entry, 'GET', '/api/auth/me', { cookie });
const login = (email, password) => rawCall(entry, 'POST', '/api/auth/login', { body: { email, password } });
const logout = (cookie) => rawCall(entry, 'POST', '/api/auth/logout', { cookie, body: {} });

test('register creates the account, answers 201 { id, email } and sets an HttpOnly SameSite=Lax session cookie', async () => {
  const email = randomEmail();
  const res = await rawCall(entry, 'POST', '/api/auth/register', { body: { email, password: testPassword } });
  assert.equal(res.status, 201);
  assert.deepEqual(Object.keys(res.body).sort(), ['email', 'id']);
  assert.equal(res.body.email, email);
  const setCookie = res.headers.get('set-cookie');
  assert.match(setCookie, /^sid=[0-9a-f]{64};/);
  assert.match(setCookie, /HttpOnly/i);
  assert.match(setCookie, /SameSite=Lax/i);
  assert.match(setCookie, /Path=\//);
  const who = await me(sessionCookie(res.headers));
  assert.equal(who.status, 200);
  assert.deepEqual(who.body, { id: res.body.id, email });
});

test('emails are case-insensitive: stored lower-case, and a duplicate in any case is rejected with 409', async () => {
  const email = randomEmail();
  const upper = email.toUpperCase();
  const first = await rawCall(entry, 'POST', '/api/auth/register', { body: { email: upper, password: testPassword } });
  assert.equal(first.status, 201);
  assert.equal(first.body.email, email);
  const again = await rawCall(entry, 'POST', '/api/auth/register', { body: { email, password: 'another password' } });
  assert.equal(again.status, 409);
  assert.deepEqual(again.body, { error: 'Email already registered' });
  assert.equal(again.headers.get('set-cookie'), null, 'no session for a rejected registration');
});

test('register rejects invalid input with 400 and no cookie', async () => {
  const bad = [
    {},
    { email: 'not-an-email', password: testPassword },
    { email: randomEmail(), password: 'short' },
    { email: randomEmail(), password: 12345678 },
    { email: 5, password: testPassword }
  ];
  for (const body of bad) {
    const res = await rawCall(entry, 'POST', '/api/auth/register', { body });
    assert.equal(res.status, 400, JSON.stringify(body));
    assert.equal(typeof res.body.error, 'string');
    assert.equal(res.headers.get('set-cookie'), null);
  }
});

test('login with the right password answers 200 and a new session; a wrong password or unknown email gets the same generic 401', async () => {
  const user = await register(entry);
  const ok = await login(user.email.toUpperCase(), user.password);
  assert.equal(ok.status, 200);
  assert.deepEqual(ok.body, { id: user.id, email: user.email });
  const cookie = sessionCookie(ok.headers);
  assert.ok(cookie && cookie !== user.cookie, 'a new session token per login');
  assert.equal((await me(cookie)).status, 200);

  const wrong = await login(user.email, 'wrong password!');
  const unknown = await login(randomEmail(), user.password);
  for (const res of [wrong, unknown]) {
    assert.equal(res.status, 401);
    assert.deepEqual(res.body, { error: 'Invalid email or password' });
    assert.equal(res.headers.get('set-cookie'), null);
  }
  assert.equal((await login(user.email, 42)).status, 400);
});

test('logout revokes the session on the server: the old cookie is rejected afterwards, other sessions stay valid', async () => {
  const user = await register(entry);
  const second = sessionCookie((await login(user.email, user.password)).headers);
  const out = await logout(user.cookie);
  assert.equal(out.status, 204);
  assert.match(out.headers.get('set-cookie'), /^sid=;.*Max-Age=0/i, 'the browser cookie is cleared');
  // A client that kept the old cookie (for example a stolen copy) is rejected: revocation is real.
  const after = await me(user.cookie);
  assert.equal(after.status, 401);
  assert.deepEqual(after.body, { error: 'Authentication required' });
  assert.equal((await rawCall(entry, 'GET', '/api/docs', { cookie: user.cookie })).status, 401);
  assert.equal((await me(second)).status, 200, 'logging out one session does not end the others');
  assert.equal((await logout(user.cookie)).status, 204, 'logout is idempotent');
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

test('emails must be ASCII; an over-long password never logs in and costs no hashing', async () => {
  const res = await rawCall(entry, 'POST', '/api/auth/register', { body: { email: 'ünïcode@test.example', password: testPassword } });
  assert.equal(res.status, 400);
  const user = await register(entry);
  const long = await login(user.email, 'x'.repeat(201));
  assert.equal(long.status, 401);
  assert.deepEqual(long.body, { error: 'Invalid email or password' });
});

test('malformed JSON: 401 first without a session, then a JSON 400 (never an HTML page or a stack trace)', async () => {
  const user = await register(entry);
  const doc = (await rawCall(entry, 'POST', '/api/docs', { body: { title: 'bad json' }, cookie: user.cookie })).body;
  const anonymous = await rawCall(entry, 'PUT', '/api/docs/' + doc.id, { rawBody: '{"content": ' });
  assert.equal(anonymous.status, 401);
  const signedIn = await rawCall(entry, 'PUT', '/api/docs/' + doc.id, { rawBody: '{"content": ', cookie: user.cookie });
  assert.equal(signedIn.status, 400);
  assert.deepEqual(signedIn.body, { error: 'Invalid JSON body' });
  const reg = await rawCall(entry, 'POST', '/api/auth/register', { rawBody: '{oops' });
  assert.equal(reg.status, 400);
  assert.deepEqual(reg.body, { error: 'Invalid JSON body' });
});

test('routes match exact paths only: case or trailing-slash variants of the auth endpoints are 404', async () => {
  for (const path of ['/api/auth/login/', '/API/AUTH/LOGIN', '/api/auth/Register', '/API/DOCS']) {
    const res = await rawCall(entry, 'POST', path, { body: { email: 'a@b.cd', password: 'whatever!' } });
    assert.equal(res.status, 404, path);
  }
});

test('the session works on every replica (sessions live in Postgres, the app tier stays stateless)', async () => {
  const urls = (process.env.API_URLS || '').split(',').filter(Boolean);
  const user = await register(entry);
  for (const base of urls) {
    assert.equal((await rawCall(base, 'GET', '/api/auth/me', { cookie: user.cookie })).status, 200, base);
  }
});
