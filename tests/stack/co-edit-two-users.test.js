// Phase 4 AC4 (P4-D7d 7d-4): two DIFFERENT users (an owner and an Editor, each signed in through the fake
// WorkOS) edit the same document in real time, through nginx, one on each replica. Deterministic (approved in
// the 4d plan, point 6): each user sees the other's typing (R1 deltas, both directions), and the collision is
// produced by two PUTs on the same base version (one 200, one 409 that keeps nothing of the loser), not by
// timing two saves inside one save window.
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { up, baseUrl } = require('../helpers/compose');
const { register, rawCall } = require('../helpers/http');
const { connected, join, record, closeAll, until } = require('../helpers/realtime');

test.after(closeAll);
const origin = { origin: baseUrl }; // the test stack's own origin (the socket helper defaults to port 3000)
const sha256 = (text) => crypto.createHash('sha256').update(text).digest('hex');

test('AC4: an owner and an Editor co-edit live across both replicas; same-version saves give one 200 and one 409', async () => {
  await up();
  const [owner, editor] = await Promise.all([register(baseUrl), register(baseUrl)]);
  const doc = (await rawCall(baseUrl, 'POST', '/api/docs', { body: { title: 'together' }, cookie: owner.cookie })).body;
  const share = await rawCall(baseUrl, 'PUT', `/api/docs/${doc.id}/access`, { body: { email: editor.email, level: 'editor' }, cookie: owner.cookie });
  assert.equal(share.status, 200);

  const ownerSocket = await connected(baseUrl + '/_replica/app1', owner.cookie, origin);
  const editorSocket = await connected(baseUrl + '/_replica/app2', editor.cookie, origin);
  assert.deepEqual(await join(ownerSocket, doc.id), { ok: true });
  assert.deepEqual(await join(editorSocket, doc.id), { ok: true }, 'the Editor joins (exactly { ok: true })');
  const toOwner = record(ownerSocket);
  const toEditor = record(editorSocket);

  // Live typing, both directions, across the replicas (through Redis).
  const first = { docId: doc.id, base: sha256(''), from: 0, to: 0, text: 'Hello' };
  ownerSocket.emit('edit', first);
  assert.ok(await until(() => toEditor.some((e) => e.name === 'edit'), 5000), 'the Editor sees the owner typing');
  assert.deepEqual(toEditor.find((e) => e.name === 'edit').msg, first);
  const second = { docId: doc.id, base: sha256('Hello'), from: 5, to: 5, text: ' world' };
  editorSocket.emit('edit', second);
  assert.ok(await until(() => toOwner.some((e) => e.name === 'edit'), 5000), 'the owner sees the Editor typing');
  assert.deepEqual(toOwner.find((e) => e.name === 'edit').msg, second);

  // The collision: both save on version 1. The first wins; the second is refused and changes nothing (P2-D3b).
  const won = await rawCall(baseUrl + '/_replica/app1', 'PUT', `/api/docs/${doc.id}`, { body: { content: 'Hello world', version: 1 }, cookie: owner.cookie });
  const lost = await rawCall(baseUrl + '/_replica/app2', 'PUT', `/api/docs/${doc.id}`, { body: { content: 'Hello there', version: 1 }, cookie: editor.cookie });
  assert.equal(won.status, 200);
  assert.deepEqual([lost.status, lost.body], [409, { error: 'Version conflict', currentVersion: 2 }]);
  // Both users learn the stored version (one "saved", the exact Phase 2 payload).
  const saved = { docId: doc.id, version: 2, hash: sha256('Hello world') };
  assert.ok(await until(() => toEditor.some((e) => e.name === 'saved') && toOwner.some((e) => e.name === 'saved'), 5000));
  assert.deepEqual(toEditor.filter((e) => e.name === 'saved').map((e) => e.msg), [saved]);
  assert.deepEqual(toOwner.filter((e) => e.name === 'saved').map((e) => e.msg), [saved]);
  const stored = (await rawCall(baseUrl, 'GET', `/api/docs/${doc.id}`, { cookie: editor.cookie })).body;
  assert.deepEqual([stored.content, stored.version], ['Hello world', 2]);
  // The Editor saves on the new version: co-editing goes on.
  const next = await rawCall(baseUrl, 'PUT', `/api/docs/${doc.id}`, { body: { content: 'Hello world, again', version: 2 }, cookie: editor.cookie });
  assert.equal(next.status, 200);
});
