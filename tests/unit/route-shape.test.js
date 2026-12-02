// Phase 5 AC1 (FR2, P5-D5 W1): every document route parses the request, calls exactly one use case with a
// plain input, and returns its output unchanged; every auth route makes exactly one AuthService call. The
// app is built with spies in place of the application and the AuthService, so nothing else could answer.
// Also: createApplication exposes the 13 use cases and the dispatcher only (no shared step leaks out).
const { test } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const path = require('node:path');
const { createApp } = require('../../src/web/app');
const { createLog } = require('../../src/infrastructure/log');
const { createApplication } = require('../../src/application');
const { createMemoryStorage } = require('../fakes/memory-storage');
const { createMemoryRealtime } = require('../fakes/memory-realtime');

const useCases = ['listDocuments', 'createDocument', 'getDocument', 'saveDocument', 'deleteDocument', 'getMyAccess', 'listAccess',
  'shareDocument', 'leaveDocument', 'removeCollaborator', 'listRevisions', 'getRevision', 'restoreRevision'];
const sha256 = (text) => crypto.createHash('sha256').update(text).digest('hex');

async function start(results) {
  const calls = [];
  const spy = (name) => async (input) => {
    calls.push([name, input]);
    return results[name];
  };
  const storage = createMemoryStorage();
  const userId = crypto.randomUUID();
  await storage.users.createIfAbsent({ id: userId, email: 'u@example.test', workosUserId: 'w1' });
  const token = crypto.randomBytes(32).toString('hex');
  await storage.sessions.create({ tokenHash: sha256(token), userId, maxAgeSeconds: 3600, workosSessionId: null });
  const auth = {
    startLogin: (input) => { calls.push(['startLogin', input]); return results.startLogin; },
    completeLogin: spy('completeLogin'),
    logout: spy('logout'),
    me: spy('me')
  };
  const app = createApp({
    config: { instance: 'unit', staticDir: path.join(__dirname, '..', '..', 'public'), secureCookie: false, publicOrigin: 'http://localhost:3000' },
    log: createLog({ instance: 'unit', write: () => {} }),
    metrics: { recordHttp() {}, recordLogin() {}, recordWorkosCall() {}, countError() {}, render: async () => ({}) },
    storage,
    sessions: storage.sessions,
    application: Object.fromEntries(useCases.map((name) => [name, spy(name)])),
    auth
  });
  const server = await new Promise((resolve) => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
  const base = 'http://127.0.0.1:' + server.address().port;
  const call = async (method, urlPath, body) => {
    const headers = { cookie: 'sid=' + token };
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    const res = await fetch(base + urlPath, { method, headers, body: body === undefined ? undefined : JSON.stringify(body), redirect: 'manual' });
    const text = await res.text();
    return { status: res.status, text, headers: res.headers };
  };
  return { calls, call, userId, close: () => new Promise((r) => server.close(r)) };
}

test('AC1: each document route calls exactly one use case with a plain input and returns its output unchanged', async () => {
  const out = Object.fromEntries(useCases.map((name) => [name, { from: name, nested: { n: 1 } }]));
  for (const name of ['deleteDocument', 'leaveDocument', 'removeCollaborator']) out[name] = undefined;
  const s = await start(out);
  try {
    const d = '/api/docs/' + crypto.randomUUID();
    const docId = d.split('/').pop();
    const other = crypto.randomUUID();
    const me = s.userId;
    // [method, path, body, use case, its input, status]
    const table = [
      ['GET', '/api/docs', undefined, 'listDocuments', { userId: me }, 200],
      ['POST', '/api/docs', { title: 'T' }, 'createDocument', { userId: me, title: 'T' }, 201],
      ['GET', d, undefined, 'getDocument', { userId: me, docId }, 200],
      ['PUT', d, { content: 'c', version: 2 }, 'saveDocument', { userId: me, docId, content: 'c', version: 2 }, 200],
      ['DELETE', d, undefined, 'deleteDocument', { userId: me, docId }, 204],
      ['GET', d + '/access/me', undefined, 'getMyAccess', { userId: me, docId }, 200],
      ['GET', d + '/access', undefined, 'listAccess', { userId: me, docId }, 200],
      ['PUT', d + '/access', { email: ' a@b.test ', level: 'viewer' }, 'shareDocument', { userId: me, docId, email: 'a@b.test', level: 'viewer' }, 200],
      ['DELETE', d + '/access/me', undefined, 'leaveDocument', { userId: me, docId }, 204],
      ['DELETE', d + '/access/' + other, undefined, 'removeCollaborator', { userId: me, docId, targetUserId: other }, 204],
      ['GET', d + '/revisions', undefined, 'listRevisions', { userId: me, docId }, 200],
      ['GET', d + '/revisions/3', undefined, 'getRevision', { userId: me, docId, number: 3 }, 200],
      ['POST', d + '/revisions/3/restore', { version: 2 }, 'restoreRevision', { userId: me, docId, number: 3, version: 2 }, 200]
    ];
    assert.deepEqual(table.map((row) => row[3]).sort(), [...useCases].sort(), 'every use case has a route');
    for (const [method, urlPath, body, name, input, status] of table) {
      s.calls.length = 0;
      const res = await s.call(method, urlPath, body);
      assert.deepEqual(s.calls, [[name, input]], method + ' ' + urlPath + ': exactly one call');
      assert.equal(res.status, status, method + ' ' + urlPath);
      assert.equal(res.text, out[name] === undefined ? '' : JSON.stringify(out[name]), method + ' ' + urlPath + ': output unchanged');
    }
  } finally {
    await s.close();
  }
});

test('AC1: each auth route makes exactly one AuthService call (login, callback, logout, me)', async () => {
  const s = await start({
    startLogin: { stateCookieValue: 'a'.repeat(32) + '.Lw', redirectUrl: 'https://identity.test/authorize' },
    completeLogin: { outcome: 'success', token: 'b'.repeat(64), maxAgeSeconds: 5, nextPath: '/doc.html' },
    logout: { logoutUrl: 'https://identity.test/logout' },
    me: { id: 'x', email: 'x@example.test' }
  });
  try {
    const one = (name) => assert.deepEqual(s.calls.map((c) => c[0]), [name]);
    let res = await s.call('GET', '/api/auth/login?provider=google&next=%2Fx');
    one('startLogin');
    assert.deepEqual(s.calls[0][1], { provider: 'google', next: '/x' });
    assert.deepEqual([res.status, res.headers.get('location')], [302, 'https://identity.test/authorize']);
    s.calls.length = 0;
    res = await s.call('GET', '/api/auth/callback?code=c&state=s');
    one('completeLogin');
    assert.deepEqual([res.status, res.headers.get('location')], [302, '/doc.html']);
    assert.match(res.headers.get('set-cookie'), new RegExp('sid=' + 'b'.repeat(64) + '; HttpOnly; SameSite=Lax; Path=/; Max-Age=5'));
    s.calls.length = 0;
    res = await s.call('POST', '/api/auth/logout', {});
    one('logout');
    assert.deepEqual([res.status, res.text], [200, JSON.stringify({ logoutUrl: 'https://identity.test/logout' })]);
    s.calls.length = 0;
    res = await s.call('GET', '/api/auth/me');
    one('me');
    assert.deepEqual([res.status, res.text], [200, JSON.stringify({ id: 'x', email: 'x@example.test' })]);
  } finally {
    await s.close();
  }
});

test('createApplication exposes the use cases and the dispatcher only (13 HTTP, 2 real-time since 5d, 4 collaborative since 2f-4)', () => {
  const storage = createMemoryStorage();
  const app = createApplication({
    documents: storage.documents, revisions: storage.revisions, users: storage.users, sessions: storage.sessions,
    realtime: createMemoryRealtime(), now: () => new Date(), log: createLog({ instance: 'unit', write: () => {} })
  });
  assert.deepEqual(Object.keys(app).sort(), [...useCases, 'joinDocument', 'checkLiveAccess', 'syncDocument', 'applyUpdate', 'persistDocument', 'releaseDocument', 'dispatch'].sort());
  for (const fn of Object.values(app)) assert.equal(typeof fn, 'function');
});
