// Phase 2 AC3: the real-time channel rejects unauthenticated connections (P2-D3c, C9).
// Also AC4 on the channel: joining another user's document is "not_found", and edits for a document a
// socket has not joined are never relayed. The database-down handshake ("unavailable") is in
// tests/stack/auth.test.js.
const test = require('node:test');
const assert = require('node:assert/strict');
const { entry, rawCall, register, login } = require('../helpers/http');
const { connect, connected, join, record, closeAll, sleep, until } = require('../helpers/realtime');
const { openClient } = require('../helpers/collab-client');
const Y = require('yjs');

const urls = (process.env.API_URLS || entry).split(',').filter(Boolean);
const newDoc = async (user, title = 'realtime auth') =>
  (await rawCall(entry, 'POST', '/api/docs', { body: { title }, cookie: user.cookie })).body;

test.after(closeAll);

test('handshakes without a valid session or from a foreign Origin are rejected with "unauthorized"', async () => {
  const user = await register(entry);
  const loggedOut = await register(entry);
  assert.ok([200, 204].includes((await rawCall(entry, 'POST', '/api/auth/logout', { cookie: loggedOut.cookie, body: {} })).status)); // 200 { logoutUrl } after a WorkOS login (C14)
  const cases = [
    ['no cookie', null, {}],
    ['garbage cookie', 'sid=not-a-token', {}],
    ['unknown token', 'sid=' + 'a'.repeat(64), {}],
    ['logged-out session', loggedOut.cookie, {}],
    ['two sid cookies', user.cookie + '; ' + loggedOut.cookie, {}],
    ['valid cookie, foreign Origin', user.cookie, { origin: 'http://evil.example' }],
    ['valid cookie, no Origin', user.cookie, { origin: null }]
  ];
  for (const base of [entry, ...urls]) {
    for (const [name, cookie, options] of cases) {
      const { socket, error } = await connect(base, cookie, options);
      assert.ok(error, name + ' on ' + base + ': rejected');
      assert.deepEqual(error.data, { code: 'unauthorized' }, name + ' on ' + base);
      assert.equal(socket.connected, false);
    }
    const ok = await connected(base, user.cookie);
    assert.equal(ok.connected, true, 'a valid session from the same origin connects on ' + base);
  }
});

test('join: own document "ok"; another user\'s, a missing or a malformed id "not_found"', async () => {
  const a = await register(entry);
  const b = await register(entry);
  const docA = await newDoc(a);
  const docB = await newDoc(b);
  const socket = await connected(entry, a.cookie);
  assert.deepEqual(await join(socket, docA.id), { ok: true });
  assert.deepEqual(await join(socket, docB.id), { error: 'not_found' });
  assert.deepEqual(await join(socket, '00000000-0000-4000-8000-000000000000'), { error: 'not_found' });
  assert.deepEqual(await join(socket, 'not-a-uuid'), { error: 'not_found' });
});

test('updates are relayed only from a socket that joined the room: another user gets nothing in, nothing out', async () => {
  const a = await register(entry);
  const b = await register(entry);
  const docA = await newDoc(a);
  const owner = await openClient(urls[0], a.cookie, docA.id);
  const peer = await openClient(urls[urls.length - 1], a.cookie, docA.id);
  const intruder = await connected(entry, b.cookie);
  assert.deepEqual(await join(intruder, docA.id), { error: 'not_found' });
  const peerLog = record(peer.socket);
  const intruderLog = record(intruder);
  // B sends an update for A's document without being in the room: refused, relayed to nobody.
  const injected = new Y.Doc();
  injected.getText('t').insert(0, 'injected');
  const refused = await intruder.timeout(3000).emitWithAck('update', { docId: docA.id, update: Y.encodeStateAsUpdate(injected) });
  assert.deepEqual(refused, { error: 'not_found' });
  // A's own typing and a REST save reach A's peer, never B.
  owner.type('from A');
  assert.equal((await rawCall(entry, 'PUT', '/api/docs/' + docA.id, { body: { content: 'saved', version: 1 }, cookie: a.cookie })).status, 200);
  assert.ok(await until(() => peerLog.some((e) => e.name === 'saved')), 'the peer got the saved event');
  await sleep(300);
  assert.ok(peerLog.some((e) => e.name === 'update'), 'and the updates');
  assert.ok(!peer.value().includes('injected'), 'the injected update was not relayed');
  assert.deepEqual(intruderLog, [], 'the other user received nothing');
});

test('logout closes the session\'s open sockets on both replicas; other sessions stay connected', async () => {
  const user = await register(entry);
  const otherCookie = await login(entry, user);
  const onApp1 = await connected(urls[0], user.cookie);
  const onApp2 = await connected(urls[urls.length - 1], user.cookie);
  const otherSession = await connected(entry, otherCookie);
  const reasons = [];
  onApp1.on('disconnect', (r) => reasons.push(r));
  onApp2.on('disconnect', (r) => reasons.push(r));
  assert.ok([200, 204].includes((await rawCall(urls[0], 'POST', '/api/auth/logout', { cookie: user.cookie, body: {} })).status));
  assert.ok(await until(() => reasons.length === 2), 'both sockets were closed: ' + JSON.stringify(reasons));
  assert.deepEqual(reasons, ['io server disconnect', 'io server disconnect']);
  await sleep(200);
  assert.equal(otherSession.connected, true, 'the user\'s other session is untouched');
  const again = await connect(entry, user.cookie);
  assert.deepEqual(again.error && again.error.data, { code: 'unauthorized' }, 'the old cookie cannot reconnect');
});
