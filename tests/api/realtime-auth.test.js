// Phase 2 AC3: the real-time channel rejects unauthenticated connections (P2-D3c, C9).
// Also AC4 on the channel: joining another user's document is "not_found", and edits for a document a
// socket has not joined are never relayed. The database-down handshake ("unavailable") is in
// tests/stack/auth.test.js.
const test = require('node:test');
const assert = require('node:assert/strict');
const { entry, rawCall, register } = require('../helpers/http');
const { connect, connected, join, record, closeAll, sleep, until } = require('../helpers/realtime');

const urls = (process.env.API_URLS || entry).split(',').filter(Boolean);
const newDoc = async (user, title = 'realtime auth') =>
  (await rawCall(entry, 'POST', '/api/docs', { body: { title }, cookie: user.cookie })).body;

test.after(closeAll);

test('handshakes without a valid session or from a foreign Origin are rejected with "unauthorized"', async () => {
  const user = await register(entry);
  const loggedOut = await register(entry);
  assert.equal((await rawCall(entry, 'POST', '/api/auth/logout', { cookie: loggedOut.cookie, body: {} })).status, 204);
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

test('edits are relayed only from a socket that joined the room: another user gets nothing in, nothing out', async () => {
  const a = await register(entry);
  const b = await register(entry);
  const docA = await newDoc(a);
  const owner = await connected(urls[0], a.cookie);
  const peer = await connected(urls[urls.length - 1], a.cookie);
  const intruder = await connected(entry, b.cookie);
  await join(owner, docA.id);
  await join(peer, docA.id);
  assert.deepEqual(await join(intruder, docA.id), { error: 'not_found' });
  const peerLog = record(peer);
  const intruderLog = record(intruder);
  // B sends an edit for A's document without being in the room: dropped.
  intruder.emit('edit', { docId: docA.id, base: 'b'.repeat(64), from: 0, to: 0, text: 'injected' });
  // A's own edit and a REST save reach A's peer, never B.
  owner.emit('edit', { docId: docA.id, base: 'c'.repeat(64), from: 0, to: 0, text: 'from A' });
  assert.equal((await rawCall(entry, 'PUT', '/api/docs/' + docA.id, { body: { content: 'saved', version: 1 }, cookie: a.cookie })).status, 200);
  assert.ok(await until(() => peerLog.length === 2), 'the peer got the edit and the saved event');
  await sleep(300);
  assert.deepEqual(peerLog.map((e) => e.name).sort(), ['edit', 'saved']);
  assert.equal(peerLog.find((e) => e.name === 'edit').msg.text, 'from A', 'the injected edit was not relayed');
  assert.deepEqual(intruderLog, [], 'the other user received nothing');
});

test('logout closes the session\'s open sockets on both replicas; other sessions stay connected', async () => {
  const user = await register(entry);
  const other = (await rawCall(entry, 'POST', '/api/auth/login', { body: { email: user.email, password: user.password } }));
  const otherCookie = /sid=[0-9a-f]{64}/.exec(other.headers.get('set-cookie'))[0];
  const onApp1 = await connected(urls[0], user.cookie);
  const onApp2 = await connected(urls[urls.length - 1], user.cookie);
  const otherSession = await connected(entry, otherCookie);
  const reasons = [];
  onApp1.on('disconnect', (r) => reasons.push(r));
  onApp2.on('disconnect', (r) => reasons.push(r));
  assert.equal((await rawCall(urls[0], 'POST', '/api/auth/logout', { cookie: user.cookie, body: {} })).status, 204);
  assert.ok(await until(() => reasons.length === 2), 'both sockets were closed: ' + JSON.stringify(reasons));
  assert.deepEqual(reasons, ['io server disconnect', 'io server disconnect']);
  await sleep(200);
  assert.equal(otherSession.connected, true, 'the user\'s other session is untouched');
  const again = await connect(entry, user.cookie);
  assert.deepEqual(again.error && again.error.data, { code: 'unauthorized' }, 'the old cookie cannot reconnect');
});
