// P5-D1 U11-U13 (5b), not wired yet: plain output (AC2), the right asked before the revision is fetched
// (4a finding 7), U13's conflict without `shared` (a restore is not counted, P5-D3 M1), the restore effect
// (AC5) and no phantom event on a lost write (P5-D4). The fake clock makes a checkpoint without waiting.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const docs = require('../../src/application/documents');
const sharing = require('../../src/application/sharing');
const uc = require('../../src/application/revisions');
const { setup, assertPlain, rejectsWith } = require('../helpers/application');

const MIN = 60 * 1000;
const sha256 = (text) => crypto.createHash('sha256').update(text).digest('hex');

// A document at version 3 with one checkpoint (revision 1 holds 'a'), an Editor and a Viewer.
async function withHistory() {
  const s = await setup();
  const owner = await s.user();
  const editor = await s.user();
  const viewer = await s.user();
  const doc = await docs.createDocument(s.deps)({ userId: owner.id, title: 'doc' });
  const share = sharing.shareDocument(s.deps);
  await share({ userId: owner.id, docId: doc.id, email: editor.email, level: 'editor' });
  await share({ userId: owner.id, docId: doc.id, email: viewer.email, level: 'viewer' });
  const save = docs.saveDocument(s.deps);
  await save({ userId: owner.id, docId: doc.id, content: 'a', version: 1 });
  s.clock.advance(10 * MIN);
  await save({ userId: owner.id, docId: doc.id, content: 'b', version: 2 });
  s.dispatched.length = 0;
  s.realtime.broadcasts.length = 0;
  return { ...s, owner, editor, viewer, doc, d: { docId: doc.id } };
}

test('U11 ListRevisions: plain summaries with byMe per reader; forbidden for a Viewer', async () => {
  const s = await withHistory();
  const mine = await uc.listRevisions(s.deps)({ userId: s.owner.id, ...s.d });
  assertPlain(mine);
  assert.deepEqual(mine.map((r) => [r.number, r.kind, r.restoredFrom, r.docVersion, r.byMe]), [[1, 'checkpoint', null, 2, true]]);
  assert.equal((await uc.listRevisions(s.deps)({ userId: s.editor.id, ...s.d }))[0].byMe, false);
  await rejectsWith(uc.listRevisions(s.deps)({ userId: s.viewer.id, ...s.d }), 'DomainError', 'forbidden');
});

test('U12 GetRevision: the summary plus content; revision_not_found; the right first (Viewer forbidden, stranger not_member, even for a missing revision)', async () => {
  const s = await withHistory();
  const out = await uc.getRevision(s.deps)({ userId: s.editor.id, ...s.d, number: 1 });
  assertPlain(out);
  assert.deepEqual([out.content, out.byMe, Object.keys(out).at(-1)], ['a', false, 'content']);
  await rejectsWith(uc.getRevision(s.deps)({ userId: s.owner.id, ...s.d, number: 9 }), 'ApplicationError', 'revision_not_found');
  await rejectsWith(uc.getRevision(s.deps)({ userId: s.viewer.id, ...s.d, number: 9 }), 'DomainError', 'forbidden');
  await rejectsWith(uc.getRevision(s.deps)({ userId: (await s.user()).id, ...s.d, number: 9 }), 'DomainError', 'not_member');
});

test('U13 RestoreRevision: plain document with the old text, DocumentRestored broadcast with restored: true', async () => {
  const s = await withHistory();
  const out = await uc.restoreRevision(s.deps)({ userId: s.editor.id, ...s.d, number: 1, version: 3 });
  assertPlain(out);
  assert.deepEqual([out.content, out.version], ['a', 4]);
  assert.deepEqual(s.dispatched.map((e) => e.type), ['DocumentRestored']);
  assert.deepEqual(s.realtime.broadcasts, [{ docId: s.doc.id, event: 'saved', payload: { docId: s.doc.id, version: 4, hash: sha256('a'), restored: true } }]);
});

test('U13 order: the right before the revision lookup (a Viewer on a missing revision is forbidden); then revision_not_found', async () => {
  const s = await withHistory();
  await rejectsWith(uc.restoreRevision(s.deps)({ userId: s.viewer.id, ...s.d, number: 9, version: 3 }), 'DomainError', 'forbidden');
  await rejectsWith(uc.restoreRevision(s.deps)({ userId: s.editor.id, ...s.d, number: 9, version: 3 }), 'ApplicationError', 'revision_not_found');
  assert.deepEqual(s.dispatched, []);
});

test('U13 a stale version and a lost write are conflict with { currentVersion } only (no shared: not counted); nothing dispatched', async () => {
  const s = await withHistory();
  await rejectsWith(uc.restoreRevision(s.deps)({ userId: s.editor.id, ...s.d, number: 1, version: 2 }), 'ApplicationError', 'conflict', { currentVersion: 3 });
  s.deps.documents = { ...s.storage.documents, saveContent: async () => null };
  await rejectsWith(uc.restoreRevision(s.deps)({ userId: s.editor.id, ...s.d, number: 1, version: 3 }), 'ApplicationError', 'conflict', { currentVersion: 3 });
  assert.deepEqual(s.dispatched, []);
  assert.deepEqual(s.effects(), []);
});
