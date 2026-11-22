// P5-D1 U1-U5 (5b), not wired yet: plain output (AC2), the error code each step throws (P5-D3), the events
// dispatched and their effects (AC5), and no phantom events (P5-D4): a write that returns null, throws or
// loses a delete race dispatches nothing. In-memory repositories and real-time service (NFR3).
const { test } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const uc = require('../../src/application/documents');
const sharing = require('../../src/application/sharing');
const { setup, assertPlain, rejectsWith } = require('../helpers/application');

const sha256 = (text) => crypto.createHash('sha256').update(text).digest('hex');
const types = (events) => events.map((e) => e.type);

async function withDoc() {
  const s = await setup();
  const owner = await s.user();
  const doc = await uc.createDocument(s.deps)({ userId: owner.id, title: 'doc' });
  s.dispatched.length = 0;
  return { ...s, owner, doc };
}
async function addMember(s, doc, owner, level) {
  const member = await s.user();
  await sharing.shareDocument(s.deps)({ userId: owner.id, docId: doc.id, email: member.email, level });
  s.dispatched.length = 0;
  return member;
}

test('U1 ListDocuments: the caller\'s documents as plain list items', async () => {
  const { deps, owner, doc, user } = await withDoc();
  const out = await uc.listDocuments(deps)({ userId: owner.id });
  assertPlain(out);
  assert.deepEqual(out, [{ id: doc.id, title: 'doc', updatedAt: doc.updatedAt }]);
  assert.deepEqual(await uc.listDocuments(deps)({ userId: (await user()).id }), []);
});

test('U2 CreateDocument: plain document, DocumentCreated dispatched with no effect; a domain rule dispatches nothing', async () => {
  const s = await setup();
  const owner = await s.user();
  const out = await uc.createDocument(s.deps)({ userId: owner.id, title: '  New  ' });
  assertPlain(out);
  assert.deepEqual(Object.keys(out), ['id', 'title', 'content', 'version', 'createdAt', 'updatedAt']);
  assert.deepEqual([out.title, out.content, out.version], ['New', '', 1]);
  assert.deepEqual(types(s.dispatched), ['DocumentCreated']);
  assert.deepEqual(s.effects(), []);
  s.dispatched.length = 0;
  await rejectsWith(uc.createDocument(s.deps)({ userId: owner.id, title: '  ' }), 'DomainError', 'title_required');
  assert.deepEqual(s.dispatched, []);
});

test('U3 GetDocument: plain document for a member; not_found for a missing row; not_member for a stranger', async () => {
  const { deps, owner, doc, user } = await withDoc();
  const out = await uc.getDocument(deps)({ userId: owner.id, docId: doc.id });
  assertPlain(out);
  assert.deepEqual(out, doc);
  await rejectsWith(uc.getDocument(deps)({ userId: owner.id, docId: crypto.randomUUID() }), 'ApplicationError', 'not_found');
  await rejectsWith(uc.getDocument(deps)({ userId: (await user()).id, docId: doc.id }), 'DomainError', 'not_member');
});

test('U4 SaveDocument: plain document, DocumentSaved dispatched, saved broadcast with the hash of the stored content', async () => {
  const s = await withDoc();
  const out = await uc.saveDocument(s.deps)({ userId: s.owner.id, docId: s.doc.id, content: 'hello', version: 1 });
  assertPlain(out);
  assert.deepEqual([out.content, out.version], ['hello', 2]);
  assert.deepEqual(types(s.dispatched), ['DocumentSaved']);
  assert.deepEqual(s.realtime.broadcasts, [{ docId: s.doc.id, event: 'saved', payload: { docId: s.doc.id, version: 2, hash: sha256('hello') } }]);
});

test('U4 SaveDocument: the right before the version (forbidden); a stale version is conflict with { currentVersion, shared }', async () => {
  const s = await withDoc();
  const viewer = await addMember(s, s.doc, s.owner, 'viewer');
  await rejectsWith(uc.saveDocument(s.deps)({ userId: viewer.id, docId: s.doc.id, content: 'x', version: 99 }), 'DomainError', 'forbidden');
  await rejectsWith(uc.saveDocument(s.deps)({ userId: s.owner.id, docId: s.doc.id, content: 'x', version: 7 }), 'ApplicationError', 'conflict', { currentVersion: 1, shared: true });
  const mine = await uc.createDocument(s.deps)({ userId: s.owner.id, title: 'mine' });
  await rejectsWith(uc.saveDocument(s.deps)({ userId: s.owner.id, docId: mine.id, content: 'x', version: 7 }), 'ApplicationError', 'conflict', { currentVersion: 1, shared: false });
  assert.deepEqual(s.effects(), []);
});

test('U4 lost write (saveContent returns null): conflict with the stored version and shared; nothing dispatched (no phantom)', async () => {
  const s = await withDoc();
  s.deps.documents = { ...s.storage.documents, saveContent: async () => null };
  await rejectsWith(uc.saveDocument(s.deps)({ userId: s.owner.id, docId: s.doc.id, content: 'x', version: 1 }), 'ApplicationError', 'conflict', { currentVersion: 1, shared: false });
  assert.deepEqual(s.dispatched, []);
  assert.deepEqual(s.effects(), []);
});

test('U4 lost write: the domain is asked again on the fresh state, so a member removed meanwhile gets not_member, not conflict', async () => {
  const s = await withDoc();
  const editor = await addMember(s, s.doc, s.owner, 'editor');
  s.deps.documents = {
    ...s.storage.documents,
    saveContent: async () => {
      await sharing.removeCollaborator({ ...s.deps, documents: s.storage.documents })({ userId: s.owner.id, docId: s.doc.id, targetUserId: editor.id });
      s.dispatched.length = 0;
      return null;
    }
  };
  await rejectsWith(uc.saveDocument(s.deps)({ userId: editor.id, docId: s.doc.id, content: 'x', version: 1 }), 'DomainError', 'not_member');
  assert.deepEqual(s.dispatched, []);
});

test('U4 lost write on a deleted document is not_found; a saveContent that throws passes through; neither dispatches', async () => {
  const s = await withDoc();
  s.deps.documents = { ...s.storage.documents, saveContent: async () => null, load: async (id) => (s.loaded++ ? null : s.storage.documents.load(id)) };
  s.loaded = 0;
  await rejectsWith(uc.saveDocument(s.deps)({ userId: s.owner.id, docId: s.doc.id, content: 'x', version: 1 }), 'ApplicationError', 'not_found');
  const failure = new Error('storage down');
  s.deps.documents = { ...s.storage.documents, saveContent: async () => { throw failure; } };
  await assert.rejects(uc.saveDocument(s.deps)({ userId: s.owner.id, docId: s.doc.id, content: 'x', version: 1 }), (err) => err === failure);
  assert.deepEqual(s.dispatched, []);
  assert.deepEqual(s.effects(), []);
});

test('U5 DeleteDocument: DocumentDeleted disconnects everyone; a member without the right is forbidden', async () => {
  const s = await withDoc();
  const editor = await addMember(s, s.doc, s.owner, 'editor');
  await rejectsWith(uc.deleteDocument(s.deps)({ userId: editor.id, docId: s.doc.id }), 'DomainError', 'forbidden');
  assert.equal(await uc.deleteDocument(s.deps)({ userId: s.owner.id, docId: s.doc.id }), undefined);
  assert.deepEqual(types(s.dispatched), ['DocumentDeleted']);
  assert.deepEqual(s.realtime.disconnectedFromDoc, [{ docId: s.doc.id, userId: undefined }]);
  await rejectsWith(uc.getDocument(s.deps)({ userId: s.owner.id, docId: s.doc.id }), 'ApplicationError', 'not_found');
});

test('U5 a delete that loses the race (delete returns false) is not_found and dispatches nothing', async () => {
  const s = await withDoc();
  s.deps.documents = { ...s.storage.documents, delete: async () => false };
  await rejectsWith(uc.deleteDocument(s.deps)({ userId: s.owner.id, docId: s.doc.id }), 'ApplicationError', 'not_found');
  assert.deepEqual(s.dispatched, []);
  assert.deepEqual(s.effects(), []);
});

test('AC5: with a dispatcher that drops events, a save and a delete have no effect at all', async () => {
  const s = await withDoc();
  const deps = { ...s.deps, dispatch: () => {} };
  await uc.saveDocument(deps)({ userId: s.owner.id, docId: s.doc.id, content: 'x', version: 1 });
  await uc.deleteDocument(deps)({ userId: s.owner.id, docId: s.doc.id });
  assert.deepEqual(s.effects(), []);
});

test('phantom: a create or a delete whose write throws dispatches nothing (U2, U5)', async () => {
  const s = await withDoc();
  const failure = new Error('storage down');
  const isFailure = (err) => err === failure;
  s.deps.documents = { ...s.storage.documents, create: async () => { throw failure; }, delete: async () => { throw failure; } };
  await assert.rejects(uc.createDocument(s.deps)({ userId: s.owner.id, title: 'x' }), isFailure);
  await assert.rejects(uc.deleteDocument(s.deps)({ userId: s.owner.id, docId: s.doc.id }), isFailure);
  assert.deepEqual(s.dispatched, []);
  assert.deepEqual(s.effects(), []);
});
