// Phase 2 AC5 (NFR2) and AC6: edits reach the other sessions on the same document within 500 ms (p95),
// across replicas, and nothing reaches sessions on other documents or of other users.
// Also the saved { version, hash } event (P2-D3b) and that a peer's next PUT with that version succeeds.
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { entry, rawCall, register } = require('../helpers/http');
const { connected, join, record, closeAll, sleep, until, p95 } = require('../helpers/realtime');

const urls = (process.env.API_URLS || entry).split(',').filter(Boolean);
const sha256 = (text) => crypto.createHash('sha256').update(text).digest('hex');

test.after(closeAll);

test('100 edits at the 100 ms cadence reach peers on the other replica and through nginx with p95 < 500 ms; other documents and users get nothing', async () => {
  const user = await register(entry);
  const other = await register(entry);
  const post = (u, title) => rawCall(entry, 'POST', '/api/docs', { body: { title }, cookie: u.cookie });
  const x = (await post(user, 'doc X')).body;
  const y = (await post(user, 'doc Y')).body;
  const z = (await post(other, 'doc Z')).body;

  const sender = await connected(urls[0], user.cookie); // app1
  const crossPeer = await connected(urls[urls.length - 1], user.cookie); // app2: needs the Redis fan-out
  const nginxPeer = await connected(entry, user.cookie); // whichever replica nginx picked
  const otherDoc = await connected(entry, user.cookie); // same user, document Y
  const otherUser = await connected(entry, other.cookie); // another user, document Z
  for (const [s, d] of [[sender, x], [crossPeer, x], [nginxPeer, x], [otherDoc, y], [otherUser, z]]) {
    assert.deepEqual(await join(s, d.id), { ok: true });
  }
  const logs = { sender: record(sender), crossPeer: record(crossPeer), nginxPeer: record(nginxPeer), otherDoc: record(otherDoc), otherUser: record(otherUser) };

  const sentAt = [];
  let text = '';
  for (let i = 0; i < 100; i++) {
    const add = 'edit ' + i + '\n';
    sentAt.push(performance.now());
    sender.emit('edit', { docId: x.id, base: sha256(text), from: text.length, to: text.length, text: add });
    text += add;
    await sleep(100);
  }
  assert.ok(await until(() => logs.crossPeer.length === 100 && logs.nginxPeer.length === 100, 5000), 'all 100 edits arrived');
  for (const name of ['crossPeer', 'nginxPeer']) {
    const latencies = logs[name].map((e) => e.at - sentAt[Number(/edit (\d+)/.exec(e.msg.text)[1])]);
    const value = p95(latencies);
    console.log('NFR2 ' + name + ': p95 ' + value.toFixed(1) + ' ms, max ' + Math.max(...latencies).toFixed(1) + ' ms');
    assert.ok(value < 500, name + ' p95 ' + value + ' ms');
    // In order, unchanged.
    assert.deepEqual(logs[name].map((e) => e.msg.text), Array.from({ length: 100 }, (_, i) => 'edit ' + i + '\n'));
    assert.equal(logs[name][0].msg.docId, x.id);
  }
  await sleep(300);
  assert.equal(logs.sender.length, 0, 'the sender does not get its own edits back');
  assert.equal(logs.otherDoc.length, 0, 'AC6: a session on another document receives nothing');
  assert.equal(logs.otherUser.length, 0, 'AC6: another user receives nothing');
});

test('after a PUT the room gets saved { docId, version, hash of the stored content }; a clean peer saves with that version (200, not 409)', async () => {
  const user = await register(entry);
  const doc = (await rawCall(entry, 'POST', '/api/docs', { body: { title: 'saved event' }, cookie: user.cookie })).body;
  const a = await connected(urls[0], user.cookie);
  const b = await connected(urls[urls.length - 1], user.cookie);
  await join(a, doc.id);
  await join(b, doc.id);
  const logA = record(a);
  const logB = record(b);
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

test('malformed edits are dropped, not relayed', async () => {
  const user = await register(entry);
  const doc = (await rawCall(entry, 'POST', '/api/docs', { body: { title: 'malformed' }, cookie: user.cookie })).body;
  const a = await connected(entry, user.cookie);
  const b = await connected(entry, user.cookie);
  await join(a, doc.id);
  await join(b, doc.id);
  const log = record(b);
  const good = { docId: doc.id, base: sha256(''), from: 0, to: 0, text: 'ok' };
  for (const bad of [null, 'text', { ...good, base: 'short' }, { ...good, from: -1 }, { ...good, from: 2, to: 1 }, { ...good, text: 5 }, { ...good, from: 1.5 }]) {
    a.emit('edit', bad);
  }
  a.emit('edit', good);
  assert.ok(await until(() => log.length >= 1));
  await sleep(300);
  assert.deepEqual(log.map((e) => e.msg), [good]);
});
