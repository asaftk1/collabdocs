// P5-D1 U6-U10 (5b), not wired yet: plain output (AC2), error codes, events and their effects (AC5), and no
// phantom events through changeAccess (P5-D4): a `decide` that throws, a commit that fails after `decide`,
// and a missing document (decide never runs) dispatch nothing. In-memory repositories (NFR3).
const { test } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const docs = require('../../src/application/documents');
const uc = require('../../src/application/sharing');
const { setup, assertPlain, rejectsWith } = require('../helpers/application');

const types = (events) => events.map((e) => e.type);

async function withDoc() {
  const s = await setup();
  const owner = await s.user();
  const doc = await docs.createDocument(s.deps)({ userId: owner.id, title: 'doc' });
  const share = (email, level, userId = owner.id) => uc.shareDocument(s.deps)({ userId, docId: doc.id, email, level });
  s.dispatched.length = 0;
  return { ...s, owner, doc, share };
}

test('U6 GetMyAccess: { level } for each member; not_member for a stranger; not_found for a missing row', async () => {
  const s = await withDoc();
  const editor = await s.user();
  await s.share(editor.email, 'editor');
  const mine = await uc.getMyAccess(s.deps)({ userId: s.owner.id, docId: s.doc.id });
  assertPlain(mine);
  assert.deepEqual([mine, await uc.getMyAccess(s.deps)({ userId: editor.id, docId: s.doc.id })], [{ level: 'owner' }, { level: 'editor' }]);
  await rejectsWith(uc.getMyAccess(s.deps)({ userId: (await s.user()).id, docId: s.doc.id }), 'DomainError', 'not_member');
  await rejectsWith(uc.getMyAccess(s.deps)({ userId: s.owner.id, docId: crypto.randomUUID() }), 'ApplicationError', 'not_found');
});

test('U7 ListAccess: plain entries for the owner; forbidden for an Editor', async () => {
  const s = await withDoc();
  const editor = await s.user();
  await s.share(editor.email, 'editor');
  const list = await uc.listAccess(s.deps)({ userId: s.owner.id, docId: s.doc.id });
  assertPlain(list);
  assert.deepEqual(list.map((g) => [g.userId, g.email, g.level]), [[editor.id, editor.email, 'editor']]);
  assert.deepEqual(Object.keys(list[0]), ['userId', 'email', 'level', 'grantedAt']);
  await rejectsWith(uc.listAccess(s.deps)({ userId: editor.id, docId: s.doc.id }), 'DomainError', 'forbidden');
});

test('U8 ShareDocument: a new member gets a plain entry and CollaboratorAdded, with no effect', async () => {
  const s = await withDoc();
  const member = await s.user();
  const out = await s.share(member.email, 'viewer');
  assertPlain(out);
  assert.deepEqual(Object.keys(out), ['userId', 'email', 'level', 'grantedAt']);
  assert.deepEqual([out.userId, out.email, out.level], [member.id, member.email, 'viewer']);
  assert.deepEqual(types(s.dispatched), ['CollaboratorAdded']);
  assert.deepEqual(s.effects(), []);
});

test('U8 the same level again returns the existing entry with no event; a level change disconnects that member', async () => {
  const s = await withDoc();
  const member = await s.user();
  const first = await s.share(member.email, 'viewer');
  s.dispatched.length = 0;
  assert.deepEqual(await s.share(member.email, 'viewer'), first);
  assert.deepEqual(s.dispatched, []);
  const changed = await s.share(member.email, 'editor');
  assert.equal(changed.level, 'editor');
  assert.deepEqual(types(s.dispatched), ['CollaboratorLevelChanged']);
  assert.deepEqual(s.realtime.disconnectedFromDoc, [{ docId: s.doc.id, userId: member.id }]);
});

test('U8 phantoms: no account, sharing with the owner (decide throws), a missing document: nothing dispatched', async () => {
  const s = await withDoc();
  await rejectsWith(s.share('nobody@example.test', 'viewer'), 'DomainError', 'no_account');
  await rejectsWith(s.share(s.owner.email, 'editor'), 'DomainError', 'share_with_owner');
  const member = await s.user();
  await rejectsWith(uc.shareDocument(s.deps)({ userId: s.owner.id, docId: crypto.randomUUID(), email: member.email, level: 'viewer' }), 'ApplicationError', 'not_found');
  assert.deepEqual(s.dispatched, []);
  assert.deepEqual(s.effects(), []);
});

test('phantom: a commit that fails after decide accepted the change dispatches nothing (U8, U9, U10)', async () => {
  const s = await withDoc();
  const member = await s.user();
  await s.share(member.email, 'editor');
  s.dispatched.length = 0;
  const failure = new Error('commit failed');
  s.deps.documents = {
    ...s.storage.documents,
    changeAccess: async (id, decide) => {
      decide(await s.storage.documents.load(id)); // the domain accepts, then the transaction fails
      throw failure;
    }
  };
  const isFailure = (err) => err === failure;
  await assert.rejects(s.share(member.email, 'viewer'), isFailure);
  await assert.rejects(uc.leaveDocument(s.deps)({ userId: member.id, docId: s.doc.id }), isFailure);
  await assert.rejects(uc.removeCollaborator(s.deps)({ userId: s.owner.id, docId: s.doc.id, targetUserId: member.id }), isFailure);
  assert.deepEqual(s.dispatched, []);
  assert.deepEqual(s.effects(), []);
});

test('U9 LeaveDocument: the leaver\'s sockets are disconnected; the owner cannot leave (no event); not_found for a missing row', async () => {
  const s = await withDoc();
  const member = await s.user();
  await s.share(member.email, 'viewer');
  s.dispatched.length = 0;
  assert.equal(await uc.leaveDocument(s.deps)({ userId: member.id, docId: s.doc.id }), undefined);
  assert.deepEqual(types(s.dispatched), ['CollaboratorRemoved']);
  assert.deepEqual(s.realtime.disconnectedFromDoc, [{ docId: s.doc.id, userId: member.id }]);
  s.dispatched.length = 0;
  await rejectsWith(uc.leaveDocument(s.deps)({ userId: s.owner.id, docId: s.doc.id }), 'DomainError', 'owner_cannot_leave');
  await rejectsWith(uc.leaveDocument(s.deps)({ userId: member.id, docId: crypto.randomUUID() }), 'ApplicationError', 'not_found');
  assert.deepEqual(s.dispatched, []);
});

test('U10 RemoveCollaborator: the member is disconnected (id in any case); removing a non-member has no event and no effect', async () => {
  const s = await withDoc();
  const member = await s.user();
  await s.share(member.email, 'editor');
  s.dispatched.length = 0;
  const remove = (targetUserId, userId = s.owner.id) => uc.removeCollaborator(s.deps)({ userId, docId: s.doc.id, targetUserId });
  assert.equal(await remove(member.id.toUpperCase()), undefined);
  assert.deepEqual(types(s.dispatched), ['CollaboratorRemoved']);
  assert.deepEqual(s.realtime.disconnectedFromDoc, [{ docId: s.doc.id, userId: member.id }]);
  s.dispatched.length = 0;
  await remove(member.id); // already gone
  await remove((await s.user()).id); // never a member
  assert.deepEqual(s.dispatched, []);
  assert.equal(s.realtime.disconnectedFromDoc.length, 1);
  await rejectsWith(remove(s.owner.id), 'DomainError', 'cannot_remove_owner');
  await rejectsWith(uc.removeCollaborator(s.deps)({ userId: s.owner.id, docId: crypto.randomUUID(), targetUserId: member.id }), 'ApplicationError', 'not_found');
});

test('U8 privacy order (P4-D7c 7c-2): the email is looked up first, but only a member with the share right learns no_account', async () => {
  const s = await withDoc();
  const viewer = await s.user();
  await s.share(viewer.email, 'viewer');
  await rejectsWith(s.share('nobody@example.test', 'viewer', (await s.user()).id), 'DomainError', 'not_member');
  await rejectsWith(s.share('nobody@example.test', 'viewer', viewer.id), 'DomainError', 'forbidden');
  // users down: the lookup fails before changeAccess runs (503 before 404, as in Phase 4).
  const failure = new Error('users down');
  let changeAccessCalls = 0;
  s.deps.users = { ...s.storage.users, findByEmail: async () => { throw failure; } };
  s.deps.documents = { ...s.storage.documents, changeAccess: async (...args) => { changeAccessCalls++; return s.storage.documents.changeAccess(...args); } };
  await assert.rejects(uc.shareDocument(s.deps)({ userId: s.owner.id, docId: crypto.randomUUID(), email: viewer.email, level: 'editor' }), (err) => err === failure);
  assert.equal(changeAccessCalls, 0);
});
