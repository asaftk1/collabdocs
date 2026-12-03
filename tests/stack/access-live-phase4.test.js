// Phase 4d (P4-D7c 7c-6; 4d points 1-5): access changes reach open sockets on both replicas.
// - Normal case: a level change, a leave and a delete disconnect the affected sockets on both replicas
//   (disconnectFromDoc through the Redis fan-out); a rejoin decides anew; a Viewer's edits are dropped.
// - Redis down (option (b)): the fan-out reaches only the local replica, so the session sweep (every 2 s on
//   the test stack) disconnects a removed member on the other replica.
const test = require('node:test');
const Y = require('yjs');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { compose, up, baseUrl } = require('../helpers/compose');
const { register, rawCall } = require('../helpers/http');
const { connected, join, record, closeAll, sleep, until } = require('../helpers/realtime');

// 2f-5: the edit relay is gone; a socket syncs, then sends Yjs updates (the rights rule is the same, checked at join).
const oneUpdate = (text) => {
  const doc = new Y.Doc();
  let update;
  doc.on('update', (u) => { update = u; });
  doc.getText('t').insert(0, text);
  return update;
};
const syncOf = (socket, docId) => socket.timeout(5000).emitWithAck('sync', { docId, sv: Y.encodeStateVector(new Y.Doc()) });

test.after(async () => {
  closeAll();
  await compose(['start', 'redis']).catch(() => {});
});
const origin = { origin: baseUrl }; // the test stack's own origin (the socket helper defaults to port 3000)
const sha256 = (text) => crypto.createHash('sha256').update(text).digest('hex');
const app1 = baseUrl + '/_replica/app1';
const app2 = baseUrl + '/_replica/app2';

async function sharedDoc(level) {
  const [owner, member] = await Promise.all([register(baseUrl), register(baseUrl)]);
  const doc = (await rawCall(baseUrl, 'POST', '/api/docs', { body: { title: 'live access' }, cookie: owner.cookie })).body;
  await rawCall(baseUrl, 'PUT', `/api/docs/${doc.id}/access`, { body: { email: member.email, level }, cookie: owner.cookie });
  return { owner, member, doc };
}
const closed = (socket) => new Promise((resolve) => socket.once('disconnect', (reason) => resolve(reason)));

test('7c-6: a level change, a leave and a delete disconnect the right sockets on both replicas; a Viewer\'s updates are dropped', async () => {
  await up();
  const { owner, member, doc } = await sharedDoc('editor');
  const ownerSocket = await connected(app1, owner.cookie, origin);
  const [m1, m2] = [await connected(app1, member.cookie, origin), await connected(app2, member.cookie, origin)];
  for (const s of [ownerSocket, m1]) assert.deepEqual(await join(s, doc.id), { ok: true });
  // An upper-case id joins the same canonical room (4d review 1), so the disconnect below reaches it too.
  assert.deepEqual(await join(m2, doc.id.toUpperCase()), { ok: true });
  // Deterministic proof of the canonical room (the 2 s sweep cannot cause it): the upper-case socket gets "saved".
  const toM2 = record(m2, ['saved']);
  assert.equal((await rawCall(baseUrl, 'PUT', `/api/docs/${doc.id}`, { body: { content: 'x', version: 1 }, cookie: owner.cookie })).status, 200);
  assert.ok(await until(() => toM2.length === 1, 5000), 'the upper-case socket is in the canonical room');
  // Lower the Editor to Viewer: both of the member's sockets close (one on each replica); the owner's stays.
  const reasons = Promise.all([closed(m1), closed(m2)]);
  await rawCall(baseUrl, 'PUT', `/api/docs/${doc.id}/access`, { body: { email: member.email, level: 'viewer' }, cookie: owner.cookie });
  assert.deepEqual(await reasons, ['io server disconnect', 'io server disconnect']);
  assert.ok(ownerSocket.connected);
  // The rejoin stores the Viewer right: its edits are dropped, the owner's are relayed.
  const viewer = await connected(app2, member.cookie, origin);
  assert.deepEqual(await join(viewer, doc.id), { ok: true });
  const toOwner = record(ownerSocket, ['update']);
  const toViewer = record(viewer, ['update']);
  await syncOf(viewer, doc.id);
  await syncOf(ownerSocket, doc.id);
  assert.deepEqual(await viewer.timeout(3000).emitWithAck('update', { docId: doc.id, update: oneUpdate('viewer') }), { error: 'forbidden' });
  assert.deepEqual(await ownerSocket.timeout(3000).emitWithAck('update', { docId: doc.id, update: oneUpdate('owner') }), { ok: true });
  assert.ok(await until(() => toViewer.some((e) => e.name === 'update'), 5000), 'the Viewer receives live typing');
  await sleep(300);
  assert.equal(toOwner.filter((e) => e.name === 'update').length, 0, 'the Viewer\'s update was dropped');
  // Leave: the leaver's socket closes; a rejoin is not_found.
  const left = closed(viewer);
  assert.equal((await rawCall(baseUrl, 'DELETE', `/api/docs/${doc.id}/access/me`, { cookie: member.cookie })).status, 204);
  assert.equal(await left, 'io server disconnect');
  const again = await connected(app1, member.cookie, origin);
  assert.deepEqual(await join(again, doc.id), { error: 'not_found' });
  // Delete: every socket on the document closes.
  const gone = closed(ownerSocket);
  assert.equal((await rawCall(baseUrl, 'DELETE', `/api/docs/${doc.id}`, { cookie: owner.cookie })).status, 204);
  assert.equal(await gone, 'io server disconnect');
});

test('7c-6 (b): with Redis stopped, the sweep disconnects a removed member on the other replica within a few seconds', { timeout: 2 * 60 * 1000 }, async () => {
  await up();
  const { owner, member, doc } = await sharedDoc('editor');
  const remote = await connected(app2, member.cookie, origin);
  assert.deepEqual(await join(remote, doc.id), { ok: true });
  await compose(['stop', 'redis']);
  try {
    const reason = closed(remote);
    // The removal is handled by app1; its fan-out cannot reach app2 while Redis is down.
    assert.equal((await rawCall(app1, 'DELETE', `/api/docs/${doc.id}/access/${member.id}`, { cookie: owner.cookie })).status, 204);
    const result = await Promise.race([reason, sleep(15000).then(() => 'still connected')]);
    assert.equal(result, 'io server disconnect', 'the sweep (2 s on the test stack) closed it');
  } finally {
    await compose(['start', 'redis']);
  }
});
