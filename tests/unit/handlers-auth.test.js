// AC3 (P3-D4): the sign-in handlers (login, callback, logout) on the in-memory identity provider and
// storage, through the real pipeline (createApp on 127.0.0.1, no infrastructure). Focus: the callback's
// outcome order (C13), the NFR1 login metric without the provider wait (P2-E2), the two provider log lines
// with the request ID, and the logout URL (C14).
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { startApp, sha256 } = require('../fakes/test-app');
const { userCode } = require('../fakes/memory-identity');

const stateRe = /^wos_state=([0-9a-f]{32})\.([A-Za-z0-9_-]*); HttpOnly; SameSite=Lax; Path=\/api\/auth; Max-Age=600$/;
const clearState = 'wos_state=; HttpOnly; SameSite=Lax; Path=/api/auth; Max-Age=0';

// Starts a login and returns the state cookie, as the browser would hold it.
async function beginLogin(app, query = '') {
  const res = await app.call('GET', '/api/auth/login' + query);
  assert.equal(res.status, 302);
  const cookie = res.headers.get('set-cookie');
  const [, state] = stateRe.exec(cookie);
  return { res, state, cookie: cookie.split(';')[0], location: new URL(res.headers.get('location')) };
}

const callback = (app, { code, state, cookie, extra = '' }) => {
  const params = new URLSearchParams();
  if (code !== undefined) params.set('code', code);
  if (state !== undefined) params.set('state', state);
  return app.call('GET', '/api/auth/callback?' + params + extra, { headers: cookie ? { cookie } : {} });
};

const exchanges = (app) => app.identity.calls.filter((c) => c[0] === 'exchangeCode').length;
const logins = (app) => app.metrics.calls.filter((c) => c[0] === 'recordLogin').map((c) => c[1]);
const failedTo = (res, reason, label = reason) => {
  assert.equal(res.status, 302, label);
  assert.equal(res.headers.get('location'), '/login.html?error=' + reason, label);
};

test('login: 302 to the provider with a fresh state; google; unknown provider 400; return path same-origin only', async () => {
  const app = await startApp();
  try {
    const own = await beginLogin(app);
    assert.equal(own.location.searchParams.get('provider'), 'authkit');
    assert.equal(own.location.searchParams.get('state'), own.state);
    assert.equal(own.location.searchParams.get('redirect_uri'), 'http://localhost:3000/api/auth/callback');
    const google = await beginLogin(app, '?provider=google');
    assert.equal(google.location.searchParams.get('provider'), 'GoogleOAuth');
    assert.notEqual(google.state, own.state);
    const unknown = await app.call('GET', '/api/auth/login?provider=github');
    assert.deepEqual([unknown.status, unknown.json], [400, { error: 'Unknown provider' }]);
    const next = await beginLogin(app, '?next=' + encodeURIComponent('/doc.html?id=1#x'));
    assert.equal(Buffer.from(stateRe.exec(next.res.headers.get('set-cookie'))[2], 'base64url').toString(), '/doc.html?id=1#x');
    const offsite = await beginLogin(app, '?next=' + encodeURIComponent('https://evil.example/x'));
    assert.equal(Buffer.from(stateRe.exec(offsite.res.headers.get('set-cookie'))[2], 'base64url').toString(), '/');
  } finally {
    await app.close();
  }
});

test('callback order 1-2: cancelled, then every bad code or state is invalid_state; neither calls the provider', async () => {
  const app = await startApp();
  try {
    const { state, cookie } = await beginLogin(app);
    let res = await callback(app, { state, cookie, extra: '&error=access_denied' });
    failedTo(res, 'cancelled');
    assert.equal(res.headers.get('set-cookie'), clearState, 'the state cookie is cleared on every outcome');
    // A provider error WITH a code is not "cancelled": the code and state are checked.
    res = await callback(app, { code: 'x', state: 'f'.repeat(32), cookie, extra: '&error=access_denied' });
    failedTo(res, 'invalid_state');
    for (const [label, args] of [
      ['no code', { state, cookie }],
      ['empty code', { code: '', state, cookie }],
      ['code too long', { code: 'c'.repeat(513), state, cookie }],
      ['no state', { code: 'c', cookie }],
      ['malformed state', { code: 'c', state: 'XYZ', cookie }],
      ['no cookie', { code: 'c', state }],
      ['other state', { code: 'c', state: 'e'.repeat(32), cookie }]
    ]) {
      failedTo(await callback(app, args), 'invalid_state', label);
    }
    assert.equal(exchanges(app), 0, 'the provider is never called before the state is valid');
    assert.deepEqual(logins(app), ['rejected', 'invalid', 'invalid', 'invalid', 'invalid', 'invalid', 'invalid', 'invalid', 'invalid']);
  } finally {
    await app.close();
  }
});

test('callback order 3: storage is checked before the provider: 503, and the code is not spent', async () => {
  const app = await startApp();
  try {
    const { state, cookie } = await beginLogin(app);
    app.storage.down = true;
    const res = await callback(app, { code: userCode({ email: 'a@example.test' }), state, cookie });
    assert.deepEqual([res.status, res.json], [503, { error: 'Storage unavailable' }]);
    assert.equal(exchanges(app), 0);
    assert.deepEqual(logins(app), ['error']);
  } finally {
    await app.close();
  }
});

test('callback order 4: invalid_code, then unavailable with the provider log lines carrying the request ID', async () => {
  const app = await startApp();
  try {
    const { state, cookie } = await beginLogin(app);
    failedTo(await callback(app, { code: 'fail.400', state, cookie }), 'invalid_code');
    let res = await callback(app, { code: 'fail.500', state, cookie });
    failedTo(res, 'unavailable');
    const answered = app.lines.find((l) => l.msg === 'WorkOS answered with an error');
    assert.deepEqual({ status: answered.status, level: answered.level, requestId: answered.requestId }, { status: 500, level: 'error', requestId: res.headers.get('x-request-id') });
    res = await callback(app, { code: 'slow.3500', state, cookie });
    failedTo(res, 'unavailable');
    const unreachable = app.lines.find((l) => l.msg === 'WorkOS unreachable');
    assert.deepEqual(
      { error: unreachable.error, level: unreachable.level, requestId: unreachable.requestId },
      { error: 'The operation was aborted due to timeout', level: 'error', requestId: res.headers.get('x-request-id') }
    );
    assert.deepEqual(logins(app), ['invalid', 'error', 'error']);
    assert.deepEqual(app.metrics.errorKinds(), [], 'provider failures are not counted as app errors');
  } finally {
    await app.close();
  }
});

test('callback order 5-6: unsupported_email, then account_conflict (email already used by another provider user)', async () => {
  const app = await startApp();
  try {
    const { state, cookie } = await beginLogin(app);
    failedTo(await callback(app, { code: userCode({ email: 'josé@example.test', id: 'user_accent' }), state, cookie }), 'unsupported_email');
    failedTo(await callback(app, { code: userCode({ email: 'a'.repeat(250) + '@x.test', id: 'user_long' }), state, cookie }), 'unsupported_email');
    assert.equal(await app.storage.users.findByWorkosId('user_accent'), null, 'no account is created for a rejected email');
    assert.equal(await app.storage.users.findByWorkosId('user_long'), null);
    const first = await callback(app, { code: userCode({ email: 'taken@example.test', id: 'user_first' }), state, cookie });
    assert.equal(first.headers.get('location'), '/', 'the first provider user gets the email');
    const conflict = await callback(app, { code: userCode({ email: 'Taken@Example.test', id: 'user_second' }), state, cookie });
    failedTo(conflict, 'account_conflict');
    assert.deepEqual(logins(app), ['rejected', 'rejected', 'success', 'rejected']);
  } finally {
    await app.close();
  }
});

test('callback success: our session, the return path, the provider session id kept for logout (C14)', async () => {
  const app = await startApp();
  try {
    const { state, cookie } = await beginLogin(app, '?next=' + encodeURIComponent('/doc.html?id=7'));
    const res = await callback(app, { code: userCode({ email: 'New@Example.test' }), state, cookie });
    assert.equal(res.status, 302);
    assert.equal(res.headers.get('location'), '/doc.html?id=7');
    const cookies = res.headers.getSetCookie();
    assert.equal(cookies[0], clearState, 'the state cookie is cleared first');
    const sid = /^sid=([0-9a-f]{64}); HttpOnly; SameSite=Lax; Path=\/; Max-Age=604800$/.exec(cookies[1]);
    assert.ok(sid, cookies[1]);
    const me = await app.call('GET', '/api/auth/me', { headers: { cookie: 'sid=' + sid[1] } });
    assert.equal(me.json.email, 'new@example.test', 'stored lower case');
    assert.deepEqual(logins(app), ['success']);
    const out = await app.call('POST', '/api/auth/logout', { headers: { cookie: 'sid=' + sid[1], 'Content-Type': 'application/json' }, body: '{}' });
    assert.equal(out.status, 200);
    const url = new URL(out.json.logoutUrl);
    assert.equal(url.searchParams.get('session_id'), 'session_mem_1');
    assert.equal(url.searchParams.get('return_to'), 'http://localhost:3000/login.html');
    assert.deepEqual(app.disconnected, [sha256(sid[1])]);
  } finally {
    await app.close();
  }
});

test('NFR1 (P2-E2): the login metric leaves out the time spent waiting for the provider', async () => {
  // The in-memory provider reports a 60 s wait without waiting: the callback itself takes milliseconds,
  // so with the wait left out the recorded login time is exactly 0, while the HTTP metric is not.
  const app = await startApp({ identityWaitMs: 60000 });
  try {
    const { state, cookie } = await beginLogin(app);
    const res = await callback(app, { code: userCode({ email: 'timed@example.test' }), state, cookie });
    assert.equal(res.status, 302);
    const login = app.metrics.calls.find((c) => c[0] === 'recordLogin');
    assert.deepEqual(login, ['recordLogin', 'success', 0]);
    const http = app.metrics.calls.find((c) => c[0] === 'recordHttp' && c[1].route === '/api/auth/callback');
    assert.ok(http[1].seconds > 0);
    // Also on a failure outcome.
    await callback(app, { code: 'fail.503', state, cookie });
    assert.deepEqual(app.metrics.calls.filter((c) => c[0] === 'recordLogin').at(-1), ['recordLogin', 'error', 0]);
  } finally {
    await app.close();
  }
});

test('NFR1 (P2-E2) with a real wait: the login metric is the callback time minus exactly the provider wait, counted once', async () => {
  // The provider really waits 150 ms and reports what it measured. The HTTP metric includes the wait; the
  // login metric is what is left (our own work: above 0, well below the wait). Counting the wait twice
  // would clamp it to 0; not counting it would put it above 150 ms.
  const app = await startApp({ identityRealWaitMs: 150 });
  try {
    const { state, cookie } = await beginLogin(app);
    const res = await callback(app, { code: userCode({ email: 'real-wait@example.test' }), state, cookie });
    assert.equal(res.status, 302);
    const [, result, loginSeconds] = app.metrics.calls.find((c) => c[0] === 'recordLogin');
    const http = app.metrics.calls.find((c) => c[0] === 'recordHttp' && c[1].route === '/api/auth/callback');
    assert.equal(result, 'success');
    assert.ok(http[1].seconds >= 0.15, 'the HTTP metric includes the wait: ' + http[1].seconds);
    assert.ok(loginSeconds > 0 && loginSeconds < 0.1, 'the login metric leaves the wait out once: ' + loginSeconds);
  } finally {
    await app.close();
  }
});
