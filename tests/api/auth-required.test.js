// Phase 2 AC2: every document endpoint rejects unauthenticated requests with a clear, distinguishable
// failure (401 { error: "Authentication required" }), before any validation (P2-D2b status order).
// The database-down half of the status order (503, not 401) is in tests/stack/auth.test.js.
const test = require('node:test');
const assert = require('node:assert/strict');
const { entry, client, rawCall, register } = require('../helpers/http');

const AUTH = { error: 'Authentication required' };
const unknownId = '00000000-0000-4000-8000-000000000000';

test('every document endpoint answers 401 for no cookie, a garbage cookie, an unknown token and a logged-out session', async () => {
  const own = (await client.post('/api/docs', { title: 'auth-required' })).body;
  const loggedOut = await register(entry);
  assert.ok([200, 204].includes((await rawCall(entry, 'POST', '/api/auth/logout', { cookie: loggedOut.cookie, body: {} })).status)); // 200 { logoutUrl } after a WorkOS login (C14)

  const credentials = {
    'no cookie': null,
    'garbage cookie': 'sid=not-a-token',
    'unknown token': 'sid=' + 'a'.repeat(64),
    'other cookie only': 'theme=dark',
    'logged-out session': loggedOut.cookie
  };
  // Each endpoint, including requests that would otherwise be 400 (bad id, bad body) or 404/409.
  const requests = [
    ['GET', '/api/docs'],
    ['POST', '/api/docs', { title: 'x' }],
    ['POST', '/api/docs', {}],
    ['GET', '/api/docs/' + own.id],
    ['GET', '/api/docs/' + unknownId],
    ['GET', '/api/docs/not-a-uuid'],
    ['PUT', '/api/docs/' + own.id, { content: 'x', version: 1 }],
    ['PUT', '/api/docs/' + own.id, { content: 5 }],
    ['PUT', '/api/docs/not-a-uuid', { content: 'x', version: 1 }],
    ['DELETE', '/api/docs/' + own.id],
    ['DELETE', '/api/docs/not-a-uuid'],
    ['GET', '/api/auth/me']
  ];
  for (const [name, cookie] of Object.entries(credentials)) {
    for (const [method, path, body] of requests) {
      const res = await rawCall(entry, method, path, { body, cookie });
      assert.equal(res.status, 401, `${name}: ${method} ${path}`);
      assert.deepEqual(res.body, AUTH, `${name}: ${method} ${path}`);
    }
  }
  // Nothing above changed the document.
  const after = await client.get('/api/docs/' + own.id);
  assert.equal(after.status, 200);
  assert.equal(after.body.version, 1);
});

test('the 401 is distinguishable from the other failures a signed-in user can get', async () => {
  const statuses = new Set([
    (await client.get('/api/docs/not-a-uuid')).status,
    (await client.get('/api/docs/' + unknownId)).status,
    (await client.post('/api/docs', {})).status
  ]);
  assert.deepEqual([...statuses].sort(), [400, 404]);
  assert.ok(!statuses.has(401));
});

test('operational endpoints and static pages stay open without credentials', async () => {
  assert.equal((await rawCall(entry, 'GET', '/healthz')).status, 200);
  assert.equal((await rawCall(entry, 'GET', '/metrics')).status, 200);
  for (const page of ['/', '/login.html', '/doc.html']) {
    const res = await fetch(entry + page);
    assert.equal(res.status, 200, page);
  }
});

test('write endpoints accept only application/json bodies (CSRF hardening): other content types get 415', async () => {
  const cookie = await client.cookie();
  const own = (await client.post('/api/docs', { title: 'content-type' })).body;
  const form = { 'content-type': 'application/x-www-form-urlencoded' };
  const text = { 'content-type': 'text/plain' };
  const post = await rawCall(entry, 'POST', '/api/docs', { rawBody: 'title=x', cookie, headers: form });
  assert.equal(post.status, 415);
  const put = await rawCall(entry, 'PUT', '/api/docs/' + own.id, { rawBody: '{"content":"x","version":1}', cookie, headers: text });
  assert.equal(put.status, 415);
  const out = await rawCall(entry, 'POST', '/api/auth/logout', { rawBody: 'x=1', cookie, headers: form });
  assert.equal(out.status, 415);
  assert.equal((await client.get('/api/docs/' + own.id)).body.version, 1, 'the rejected PUT changed nothing');
});
