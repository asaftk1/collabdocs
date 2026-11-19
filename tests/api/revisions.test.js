// Phase 4 AC5 (P4-D4, P4-D7c 7c-2; plan 8.3): revision history is queryable and restore works, end to end on
// the real stack (Postgres, both replicas, nginx): list, read, restore with before_restore, a stale restore
// answers 409, other tabs get "saved" with restored: true, and the earlier revisions stay.
// A revision needs real time to pass on the real stack: the change-of-saver trigger has a 1-minute floor
// (P4-D4 2b), so this test waits about 61 s once. The trigger rules themselves (10 minutes, 1 minute, never
// version 1, no duplicate) are proven with a fake clock in tests/unit/domain-document.test.js and
// tests/unit/handlers-phase4.test.js.
// The real-time join is owner-only until 4d, so the tab that must learn of the restore is the owner's own
// second tab, on the other replica; the Editor restores.
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { entry, rawCall, register } = require('../helpers/http');
const { connected, join, record, closeAll, sleep, until } = require('../helpers/realtime');

test.after(closeAll);
const urls = (process.env.API_URLS || entry).split(',').filter(Boolean);
const sha256 = (text) => crypto.createHash('sha256').update(text).digest('hex');
const call = (user, method, path, body) => rawCall(entry, method, path, { cookie: user.cookie, body });

test('AC5: list, read and restore revisions; a stale restore is 409; other tabs get restored: true; nothing is lost', { timeout: 3 * 60 * 1000 }, async () => {
  const [owner, editor] = await Promise.all([register(entry), register(entry)]);
  const doc = (await call(owner, 'POST', '/api/docs', { title: 'history' })).body;
  const d = `/api/docs/${doc.id}`;
  await call(owner, 'PUT', d + '/access', { email: editor.email, level: 'editor' });
  assert.equal((await call(owner, 'PUT', d, { content: 'good text', version: 1 })).status, 200);
  assert.deepEqual((await call(owner, 'GET', d + '/revisions')).body, [], 'no revision yet (never version 1, under 10 minutes)');

  await sleep(61 * 1000); // past the 1-minute floor of the change-of-saver trigger
  assert.equal((await call(editor, 'PUT', d, { content: 'bad edit', version: 2 })).status, 200);

  // List (no content, no names: byMe only) and read.
  const list = (await call(owner, 'GET', d + '/revisions')).body;
  assert.equal(list.length, 1);
  assert.deepEqual({ ...list[0], createdAt: typeof list[0].createdAt }, { number: 1, kind: 'checkpoint', restoredFrom: null, docVersion: 2, createdAt: 'string', byMe: true });
  assert.equal((await call(editor, 'GET', d + '/revisions')).body[0].byMe, false);
  const read = (await call(editor, 'GET', d + '/revisions/1')).body;
  assert.equal(read.content, 'good text', 'the revision holds the text the Editor replaced');

  // The owner's second tab, on the other replica, is open on the document.
  const tab = await connected(urls[urls.length - 1], owner.cookie);
  assert.deepEqual(await join(tab, doc.id), { ok: true });
  const seen = record(tab, ['saved']);

  // A stale restore (version 2, the document is at 3) is refused and changes nothing.
  const stale = await call(editor, 'POST', d + '/revisions/1/restore', { version: 2 });
  assert.deepEqual([stale.status, stale.body], [409, { error: 'Version conflict', currentVersion: 3 }]);

  const restored = await call(editor, 'POST', d + '/revisions/1/restore', { version: 3 });
  assert.equal(restored.status, 200);
  assert.deepEqual([restored.body.content, restored.body.version], ['good text', 4]);
  assert.deepEqual(Object.keys(restored.body).sort(), ['content', 'createdAt', 'id', 'title', 'updatedAt', 'version']);
  assert.ok(await until(() => seen.length === 1, 5000), 'the other tab gets "saved"');
  assert.deepEqual(seen[0].msg, { docId: doc.id, version: 4, hash: sha256('good text'), restored: true });

  // History keeps everything: the replaced text first (before_restore), then the restore.
  const after = (await call(owner, 'GET', d + '/revisions')).body;
  assert.deepEqual(after.map((r) => [r.number, r.kind, r.restoredFrom, r.docVersion]), [[3, 'restore', 1, 4], [2, 'before_restore', null, 3], [1, 'checkpoint', null, 2]]);
  assert.equal((await call(owner, 'GET', d + '/revisions/2')).body.content, 'bad edit', 'the restore erased nothing');
  assert.equal((await call(owner, 'GET', d + '/revisions/1')).body.content, 'good text');
  assert.deepEqual((await call(owner, 'GET', d + '/revisions/4')).body, { error: 'Revision not found' });
});
