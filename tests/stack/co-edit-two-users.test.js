// Phase 4 AC4 (P4-D7d 7d-4), rewritten in 2f-5 for the Yjs path (P2-F2): two DIFFERENT users (an owner and an Editor, each
// signed in through the fake WorkOS) edit the same document in real time, one on each replica. Deterministic: each user
// sees the other's typing (both directions, merged by the CRDT), the persist bumps `version`, and the collision is a PUT on a
// STALE version (409 with the stored version, nothing kept of the loser) next to a PUT on the current version (200, a live
// replace both editors see), not two saves inside one save window.
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { up, baseUrl } = require('../helpers/compose');
const { register, rawCall } = require('../helpers/http');
const { closeAll, until } = require('../helpers/realtime');
const { openClient } = require('../helpers/collab-client');

test.after(closeAll);
const sha256 = (text) => crypto.createHash('sha256').update(text).digest('hex');

test('AC4: an owner and an Editor co-edit live across both replicas; a stale-version save is a 409, a current-version save a live replace', async () => {
  await up();
  const [owner, editor] = await Promise.all([register(baseUrl), register(baseUrl)]);
  const doc = (await rawCall(baseUrl, 'POST', '/api/docs', { body: { title: 'together' }, cookie: owner.cookie })).body;
  const share = await rawCall(baseUrl, 'PUT', `/api/docs/${doc.id}/access`, { body: { email: editor.email, level: 'editor' }, cookie: owner.cookie });
  assert.equal(share.status, 200);

  const ownerClient = await openClient(baseUrl + '/_replica/app1', owner.cookie, doc.id);
  const editorClient = await openClient(baseUrl + '/_replica/app2', editor.cookie, doc.id);
  assert.deepEqual(ownerClient.joined, { ok: true });
  assert.deepEqual(editorClient.joined, { ok: true }, 'the Editor joins (exactly { ok: true })');

  // Live typing, both directions, across the replicas (through Redis).
  ownerClient.type('Hello');
  assert.ok(await until(() => editorClient.value() === 'Hello', 5000), 'the Editor sees the owner typing');
  editorClient.type(' world');
  assert.ok(await until(() => ownerClient.value() === 'Hello world', 5000), 'the owner sees the Editor typing');

  // The persist stores the merge and bumps `version`.
  const stored = async () => (await rawCall(baseUrl, 'GET', `/api/docs/${doc.id}`, { cookie: editor.cookie })).body;
  assert.ok(await until(async () => (await stored()).content === 'Hello world', 6000));
  const current = (await stored()).version;
  assert.ok(current >= 2);

  // The collision: a save on the stale version 1 is refused and changes nothing; a save on the current version is a replace.
  const lost = await rawCall(baseUrl + '/_replica/app2', 'PUT', `/api/docs/${doc.id}`, { body: { content: 'Hello there', version: 1 }, cookie: editor.cookie });
  assert.equal(lost.status, 409);
  assert.equal(lost.body.error, 'Version conflict');
  assert.ok(lost.body.currentVersion >= 2);
  const won = await rawCall(baseUrl + '/_replica/app1', 'PUT', `/api/docs/${doc.id}`, { body: { content: 'Hello replaced', version: (await stored()).version }, cookie: owner.cookie });
  assert.equal(won.status, 200);
  assert.ok(await until(() => ownerClient.value() === 'Hello replaced' && editorClient.value() === 'Hello replaced', 5000), 'both editors see the replace');
  // Both users learn the stored text (one covering "saved", the exact payload keys of Phase 2).
  const hash = sha256('Hello replaced');
  assert.ok(await until(() => editorClient.events.some((e) => e.name === 'saved' && e.msg.hash === hash) && ownerClient.events.some((e) => e.name === 'saved' && e.msg.hash === hash), 5000));
  assert.deepEqual(Object.keys(ownerClient.events.find((e) => e.msg.hash === hash).msg).sort(), ['docId', 'hash', 'version']);
  const after = await stored();
  assert.deepEqual([after.content, after.version], ['Hello replaced', won.body.version]);
  // The Editor saves on the new version: co-editing goes on.
  const next = await rawCall(baseUrl, 'PUT', `/api/docs/${doc.id}`, { body: { content: 'Hello replaced, again', version: after.version }, cookie: editor.cookie });
  assert.equal(next.status, 200);
});
