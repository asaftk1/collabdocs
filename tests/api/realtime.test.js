// Phase 2 AC5 (NFR2) and AC6 (since 2f-5 with Yjs updates): updates reach the other sessions on the same document within 500 ms (p95),
// across replicas, and nothing reaches sessions on other documents or of other users.
// Also the saved { version, hash } event (P2-D3b) and that a peer's next PUT with that version succeeds.
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { entry, rawCall, register } = require('../helpers/http');
const { connected, join, record, closeAll, sleep, until, p95 } = require('../helpers/realtime');
const { openClient } = require('../helpers/collab-client');

const urls = (process.env.API_URLS || entry).split(',').filter(Boolean);
const sha256 = (text) => crypto.createHash('sha256').update(text).digest('hex');

test.after(closeAll);

test('100 updates at the 100 ms cadence reach peers on the other replica and through nginx with p95 < 500 ms; other documents and users get nothing', async () => {
  const user = await register(entry);
  const other = await register(entry);
  const post = (u, title) => rawCall(entry, 'POST', '/api/docs', { body: { title }, cookie: u.cookie });
  const x = (await post(user, 'doc X')).body;
  const y = (await post(user, 'doc Y')).body;
  const z = (await post(other, 'doc Z')).body;

  const sender = await openClient(urls[0], user.cookie, x.id); // app1
  const crossPeer = await openClient(urls[urls.length - 1], user.cookie, x.id); // app2: needs the Redis fan-out
  const nginxPeer = await openClient(entry, user.cookie, x.id); // whichever replica nginx picked
  const otherDoc = await openClient(entry, user.cookie, y.id); // same user, document Y
  const otherUser = await openClient(entry, other.cookie, z.id); // another user, document Z
  // The arrival of each update: a snapshot of the peer's text when a remote update was applied.
  const arrivals = (peer) => {
    const log = [];
    peer.doc.on('update', (u, origin) => { if (origin === 'remote') log.push({ at: performance.now(), text: peer.value() }); });
    return log;
  };
  const logs = { crossPeer: arrivals(crossPeer), nginxPeer: arrivals(nginxPeer) };

  const sentAt = [];
  for (let i = 0; i < 100; i++) {
    sentAt.push(performance.now());
    sender.type('edit ' + i + '\n');
    await sleep(100);
  }
  const full = Array.from({ length: 100 }, (_, i) => 'edit ' + i + '\n').join('');
  assert.ok(await until(() => crossPeer.value() === full && nginxPeer.value() === full, 5000), 'all 100 updates arrived, in order');
  for (const name of ['crossPeer', 'nginxPeer']) {
    const latencies = sentAt.map((t, i) => logs[name].find((e) => e.text.includes('edit ' + i + '\n')).at - t);
    const value = p95(latencies);
    console.log('NFR2 ' + name + ': p95 ' + value.toFixed(1) + ' ms, max ' + Math.max(...latencies).toFixed(1) + ' ms');
    assert.ok(value < 500, name + ' p95 ' + value + ' ms');
  }
  await sleep(300);
  assert.equal(sender.value(), full, 'the sender keeps its own text');
  assert.equal(otherDoc.value(), '', 'AC6: a session on another document receives nothing');
  assert.equal(otherUser.value(), '', 'AC6: another user receives nothing');
});

test('after a PUT the room gets saved { docId, version, hash of the stored content }; a clean peer saves with that version (200, not 409)', async () => {
  const user = await register(entry);
  const doc = (await rawCall(entry, 'POST', '/api/docs', { body: { title: 'saved event' }, cookie: user.cookie })).body;
  const a = await connected(urls[0], user.cookie);
  const b = await connected(urls[urls.length - 1], user.cookie);
  await join(a, doc.id);
  await join(b, doc.id);
  const logA = record(a, ['saved']);
  const logB = record(b, ['saved']);
  const put = await rawCall(urls[0], 'PUT', '/api/docs/' + doc.id, { body: { content: 'stored text', version: 1 }, cookie: user.cookie });
  assert.equal(put.status, 200);
  assert.ok(await until(() => logA.length === 1 && logB.length === 1), 'both sockets (both replicas) got saved');
  for (const log of [logA, logB]) {
    assert.equal(log[0].name, 'saved');
    assert.deepEqual(log[0].msg, { docId: doc.id, version: 2, hash: sha256('stored text') });
  }
  // A peer that adopted version 2 (R6) can save on top of it.
  const next = await rawCall(urls[urls.length - 1], 'PUT', '/api/docs/' + doc.id, { body: { content: 'stored text, more', version: 2 }, cookie: user.cookie });
  assert.equal(next.status, 200);
  // A 409 does not announce anything.
  const before = logA.length;
  assert.equal((await rawCall(entry, 'PUT', '/api/docs/' + doc.id, { body: { content: 'stale', version: 2 }, cookie: user.cookie })).status, 409);
  await sleep(300);
  assert.equal(logA.length, before + 1, 'only the successful PUT was announced');
});

test('malformed updates are dropped with an answer, not relayed', async () => {
  const user = await register(entry);
  const doc = (await rawCall(entry, 'POST', '/api/docs', { body: { title: 'malformed' }, cookie: user.cookie })).body;
  const a = await openClient(entry, user.cookie, doc.id);
  const b = await openClient(entry, user.cookie, doc.id);
  for (const bad of [new Uint8Array([255, 255, 255]), new Uint8Array(0), 'text', null, 5]) {
    const answer = await a.emitRaw(bad);
    assert.ok(answer && answer.error, 'refused: ' + JSON.stringify(answer));
  }
  a.type('ok');
  assert.ok(await until(() => b.value() === 'ok'));
  await sleep(300);
  assert.equal(b.value(), 'ok');
});
