// Phase 2 stack tests for identity:
// - AC2, status order (P2-D2b): with the database down a valid session gets 503, never 401;
//   no cookie or a malformed cookie still gets 401 without touching the database.
// - AC1: passwords are stored as salted scrypt hashes, sessions as token hashes (inspected in Postgres).
// - P2-D2b: the nginx rate limit on login/register answers 429, including on the replica paths.
// - Phase 2b (P2-D3c): with the database down, the real-time handshake says "unavailable" for a valid
//   session and "unauthorized" without one; open sockets keep relaying edits, a join says "unavailable".
const test = require('node:test');
const assert = require('node:assert/strict');
const { compose, up, sleep, waitFor, status, baseUrl } = require('../helpers/compose');
const { rawCall, register, testPassword } = require('../helpers/http');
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
    // Login and logout also need the database: 503, not a misleading 401 or 204.
    const login = await rawCall(baseUrl, 'POST', '/api/auth/login', { body: { email: user.email, password: user.password } });
    assert.equal(login.status, 503);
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

test('passwords are stored as salted scrypt hashes and sessions as SHA-256 token hashes, never in plain text', async () => {
  await up();
  const a = await register(baseUrl);
  const b = await register(baseUrl, undefined, testPassword); // same password as a
  const rows = (await psql(`SELECT email || '|' || password_hash FROM users WHERE email IN ('${a.email}', '${b.email}') ORDER BY email`))
    .split('\n')
    .map((l) => l.split('|'));
  assert.equal(rows.length, 2);
  for (const [, hash] of rows) {
    assert.ok(!hash.includes(testPassword), 'no plain-text password');
    assert.match(hash, /^scrypt\$16384\$8\$1\$[A-Za-z0-9+/=]+\$[A-Za-z0-9+/=]+$/);
  }
  assert.notEqual(rows[0][1], rows[1][1], 'equal passwords get different hashes (salted)');

  const token = a.cookie.slice('sid='.length);
  assert.equal(await psql(`SELECT count(*) FROM sessions WHERE token_hash = '${token}'`), '0', 'the raw token is not stored');
  const crypto = require('node:crypto');
  const hashed = crypto.createHash('sha256').update(token).digest('hex');
  assert.equal(await psql(`SELECT count(*) FROM sessions WHERE token_hash = '${hashed}' AND expires_at > now()`), '1');
});

test('nginx rate-limits login and register per client address with 429, also on the /_replica paths', async () => {
  await up();
  await sleep(6000); // let the limiter's bucket refill from earlier tests
  for (const prefix of ['', '/_replica/app1', '/_replica/app2']) {
    const attempts = await Promise.all(
      Array.from({ length: 120 }, () =>
        rawCall(baseUrl, 'POST', prefix + '/api/auth/login', { body: { email: 'nobody@test.example', password: 'wrong password' } })
      )
    );
    const counts = {};
    attempts.forEach((r) => { counts[r.status] = (counts[r.status] || 0) + 1; });
    assert.ok(counts[429] > 0, prefix + ': some attempts are limited: ' + JSON.stringify(counts));
    assert.ok(counts[401] > 0, prefix + ': attempts within the burst reach the app: ' + JSON.stringify(counts));
    assert.deepEqual(Object.keys(counts).sort(), ['401', '429'], prefix + ': ' + JSON.stringify(counts));
    const limited = attempts.find((r) => r.status === 429);
    assert.deepEqual(limited.body, { error: 'Too many requests' });
    await sleep(6000);
  }
  // Spelling variants (case, trailing slash) are limited too; they never reach a route (404).
  for (const path of ['/api/auth/login/', '/API/AUTH/LOGIN', '/_replica/app1/api/AUTH/login']) {
    const attempts = await Promise.all(
      Array.from({ length: 120 }, () =>
        rawCall(baseUrl, 'POST', path, { body: { email: 'nobody@test.example', password: 'wrong password' } })
      )
    );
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
