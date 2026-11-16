// Phase 2 stack tests for identity (the test stack runs in WorkOS mode against the fake WorkOS, P2-E3):
// - AC2, status order (P2-D2b): with the database down a valid session gets 503, never 401;
//   no cookie or a malformed cookie still gets 401 without touching the database; the WorkOS callback
//   answers 503 (C13).
// - AC1 checks (2) and (3), P2-E10 as updated by P2-E13: no password material is stored for any user
//   (users has no password column, every row belongs to a WorkOS user); sessions are stored as token
//   hashes (inspected in Postgres). Check (1) was removed with the legacy path.
// - P2-E5 / P2-E1: with WorkOS unreachable, new logins fail cleanly and existing sessions keep working.
// - P2-D2b, C12, C13: the nginx rate limit on the login redirect and callback answers 429, including on
//   the replica paths.
// - Phase 2b (P2-D3c): with the database down, the real-time handshake says "unavailable" for a valid
//   session and "unauthorized" without one; open sockets keep relaying edits, a join says "unavailable".
const test = require('node:test');
const assert = require('node:assert/strict');
const { compose, up, sleep, waitFor, status, baseUrl } = require('../helpers/compose');
const { rawCall, register, startLogin, callback, fakeCode, setCookieValue, randomEmail } = require('../helpers/http');
const { connect, connected, join, record, closeAll, until } = require('../helpers/realtime');

test.after(closeAll);
const origin = { origin: baseUrl };

const STORAGE = { error: 'Storage unavailable' };
const AUTH = { error: 'Authentication required' };
const unknownId = '00000000-0000-4000-8000-000000000000';

async function psql(sql) {
  const { stdout } = await compose(['exec', '-T', 'db', 'sh', '-c', `psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -At -c "${sql}"`]);
  return stdout.trim();
}

test('database down: a valid session gets 503 on every document endpoint; no or malformed cookies still get 401', async () => {
  await up();
  const user = await register(baseUrl);
  const doc = (await rawCall(baseUrl, 'POST', '/api/docs', { body: { title: 'db down' }, cookie: user.cookie })).body;
  const other = (await rawCall(baseUrl, 'POST', '/api/docs', { body: { title: 'db down 2' }, cookie: user.cookie })).body;
  const pendingLogin = await startLogin(baseUrl); // the redirect needs no database
  const sender = await connected(baseUrl + '/_replica/app1', user.cookie, origin);
  const receiver = await connected(baseUrl + '/_replica/app2', user.cookie, origin);
  assert.deepEqual(await join(sender, doc.id), { ok: true });
  assert.deepEqual(await join(receiver, doc.id), { ok: true });
  const received = record(receiver, ['edit']);
  try {
    await compose(['stop', 'db']);
    // Real-time channel: the same status order as REST.
    const handshake = await connect(baseUrl, user.cookie, origin);
    assert.deepEqual(handshake.error && handshake.error.data, { code: 'unavailable' }, 'valid session, database down');
    for (const cookie of [null, 'sid=garbage']) {
      const anonymous = await connect(baseUrl, cookie, origin);
      assert.deepEqual(anonymous.error && anonymous.error.data, { code: 'unauthorized' }, String(cookie));
    }
    assert.deepEqual(await join(sender, other.id), { error: 'unavailable' }, 'a join needs the database');
    sender.emit('edit', { docId: doc.id, base: 'a'.repeat(64), from: 0, to: 0, text: 'relayed without the database' });
    assert.ok(await until(() => received.length === 1), 'open sockets keep relaying edits (no database needed)');

    const requests = [
      ['GET', '/api/docs'],
      ['POST', '/api/docs', { title: 'x' }],
      ['GET', '/api/docs/' + doc.id],
      ['GET', '/api/docs/not-a-uuid'], // auth runs before validation, and auth needs the database
      ['PUT', '/api/docs/' + doc.id, { content: 'x', version: 1 }],
      ['DELETE', '/api/docs/' + unknownId],
      ['GET', '/api/auth/me']
    ];
    for (const [method, path, body] of requests) {
      const withSession = await rawCall(baseUrl, method, path, { body, cookie: user.cookie });
      assert.equal(withSession.status, 503, 'valid session: ' + method + ' ' + path);
      assert.deepEqual(withSession.body, STORAGE);
      for (const cookie of [null, 'sid=garbage']) {
        const anonymous = await rawCall(baseUrl, method, path, { body, cookie });
        assert.equal(anonymous.status, 401, String(cookie) + ': ' + method + ' ' + path);
        assert.deepEqual(anonymous.body, AUTH);
      }
    }
    // The WorkOS callback and logout also need the database: 503, not a misleading 401, redirect or 204.
    const login = await callback(baseUrl, {
      code: fakeCode({ email: user.email }),
      state: pendingLogin.params.state,
      stateCookie: pendingLogin.stateCookie
    });
    assert.equal(login.status, 503, 'callback with the database down: ' + login.headers.get('location'));
    assert.deepEqual(login.body, STORAGE);
    assert.equal(setCookieValue(login.headers, 'sid'), null);
    // Logout cannot delete the session row: 503, but the browser cookie is cleared anyway.
    const out = await rawCall(baseUrl, 'POST', '/api/auth/logout', { cookie: user.cookie, body: {} });
    assert.equal(out.status, 503);
    assert.match(out.headers.get('set-cookie') || '', /^sid=;.*Max-Age=0/i);
  } finally {
    await compose(['start', 'db']);
  }
  const back = await waitFor(async () => (await status(baseUrl + '/healthz')) === 200, 30000, 250);
  assert.notEqual(back, null, 'healthy again after the database returns');
  // The session survived the outage: the browser was not logged out by it.
  const after = await rawCall(baseUrl, 'GET', '/api/docs/' + doc.id, { cookie: user.cookie });
  assert.equal(after.status, 200);
});

test('AC1 checks (2) and (3): no user row holds password material (no password column, WorkOS id on every row); sessions are stored as SHA-256 token hashes', async () => {
  await up();
  const a = await register(baseUrl);
  const b = await register(baseUrl);
  const rows = (await psql(`SELECT email || '|' || workos_user_id FROM users WHERE email IN ('${a.email}', '${b.email}') ORDER BY email`))
    .split('\n')
    .map((l) => l.split('|'));
  assert.equal(rows.length, 2);
  for (const [email, workosId] of rows) {
    assert.match(workosId, /^user_fake_/, email + ': linked to its WorkOS user');
  }
  // Check (3): the table has exactly these columns, so no column can hold a password or a hash.
  assert.equal(
    await psql("SELECT string_agg(column_name, ',' ORDER BY column_name) FROM information_schema.columns WHERE table_name = 'users'"),
    'created_at,email,id,workos_user_id'
  );
  assert.equal(await psql("SELECT is_nullable FROM information_schema.columns WHERE table_name = 'users' AND column_name = 'workos_user_id'"), 'NO');
  assert.match(await psql(`SELECT count(*) FROM sessions s JOIN users u ON u.id = s.user_id WHERE u.email = '${a.email}' AND s.workos_session_id LIKE 'session_fake_%'`), /^[1-9]/, 'the WorkOS session id is kept for logout');

  const token = a.cookie.slice('sid='.length);
  assert.equal(await psql(`SELECT count(*) FROM sessions WHERE token_hash = '${token}'`), '0', 'the raw token is not stored');
  const crypto = require('node:crypto');
  const hashed = crypto.createHash('sha256').update(token).digest('hex');
  assert.equal(await psql(`SELECT count(*) FROM sessions WHERE token_hash = '${hashed}' AND expires_at > now()`), '1');
});

test('nginx rate-limits the login redirect and the callback per client address with 429, also on the /_replica paths', async () => {
  await up();
  await sleep(6000); // let the limiter's bucket refill from earlier tests
  for (const [path, reached] of [['/api/auth/login', '302'], ['/api/auth/callback', '302']]) {
    for (const prefix of ['', '/_replica/app1', '/_replica/app2']) {
      const attempts = await Promise.all(Array.from({ length: 120 }, () => rawCall(baseUrl, 'GET', prefix + path)));
      const counts = {};
      attempts.forEach((r) => { counts[r.status] = (counts[r.status] || 0) + 1; });
      assert.ok(counts[429] > 0, prefix + path + ': some attempts are limited: ' + JSON.stringify(counts));
      assert.deepEqual(Object.keys(counts).sort(), [reached, '429'], prefix + path + ': ' + JSON.stringify(counts));
      const limited = attempts.find((r) => r.status === 429);
      assert.deepEqual(limited.body, { error: 'Too many requests' });
      await sleep(6000);
    }
  }
  // Spelling variants (case, trailing slash) are limited too; they never reach a route (404).
  for (const path of ['/api/auth/login/', '/API/AUTH/LOGIN', '/_replica/app1/api/AUTH/callback']) {
    const attempts = await Promise.all(Array.from({ length: 120 }, () => rawCall(baseUrl, 'GET', path)));
    const counts = {};
    attempts.forEach((r) => { counts[r.status] = (counts[r.status] || 0) + 1; });
    assert.ok(counts[429] > 0, path + ': limited: ' + JSON.stringify(counts));
    assert.deepEqual(Object.keys(counts).filter((c) => c !== '429' && c !== '404'), [], path + ': ' + JSON.stringify(counts));
    await sleep(6000);
  }
  // Document endpoints are not rate limited.
  const user = await register(baseUrl);
  const burst = await Promise.all(Array.from({ length: 120 }, () => rawCall(baseUrl, 'GET', '/api/docs', { cookie: user.cookie })));
  assert.ok(burst.every((r) => r.status === 200));
});

test('WorkOS unreachable (P2-E1): a new login is sent back to the login page with "unavailable"; existing sessions keep working', async () => {
  await up();
  const user = await register(baseUrl);
  const pending = await startLogin(baseUrl);
  try {
    await compose(['stop', 'fake-workos']);
    const res = await callback(baseUrl, { code: fakeCode({ email: randomEmail() }), state: pending.params.state, stateCookie: pending.stateCookie });
    assert.equal(res.status, 302);
    assert.equal(res.headers.get('location'), '/login.html?error=unavailable');
    assert.equal(setCookieValue(res.headers, 'sid'), null);
    assert.equal((await rawCall(baseUrl, 'GET', '/api/docs', { cookie: user.cookie })).status, 200, 'a session made before the outage still works');
    assert.equal((await rawCall(baseUrl, 'GET', '/healthz')).status, 200, 'WorkOS is not part of health');
  } finally {
    await compose(['start', 'fake-workos']);
  }
});
