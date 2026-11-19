// Phase 4 AC3 (domain side), AC6: the P4-D3 permission model through Document.can() and the grant rules,
// with plain values only (NFR2). The expected table is written out here, independent of access-level.js.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { Document, MAX_COLLABORATORS } = require('../../src/domain/document');
const { AccessLevel } = require('../../src/domain/access-level');
const { DomainError } = require('../../src/domain/errors');

const T0 = new Date('2026-11-19T10:00:00Z');
const code = (c) => (err) => err instanceof DomainError && err.code === c;

function doc(collaborators = []) {
  return Document.load({
    id: 'd1',
    title: 'Plan',
    ownerId: 'owner',
    content: 'text',
    version: 3,
    createdAt: T0,
    updatedAt: T0,
    collaborators: collaborators.map(([userId, level]) => ({ userId, level, grantedAt: T0 })),
    lastRevisionNumber: null,
    lastRevisionAt: null,
    lastRevisionVersion: null,
    lastSavedBy: 'owner'
  });
}
const shared = () => doc([['ed', 'editor'], ['vi', 'viewer']]);

// P4-D3 rights table: action -> [owner, editor, viewer, not a member].
const expected = {
  read: [true, true, true, false],
  edit: [true, true, false, false],
  history: [true, true, false, false],
  restore: [true, true, false, false],
  share: [true, false, false, false],
  viewAccess: [true, false, false, false],
  delete: [true, false, false, false]
};
const users = ['owner', 'ed', 'vi', 'stranger'];

test('P4-D3: the full rights table through can(), and no action is left untested', () => {
  const d = shared();
  assert.deepEqual([...AccessLevel.ACTIONS].sort(), Object.keys(expected).sort());
  for (const [action, row] of Object.entries(expected)) {
    users.forEach((u, i) => assert.equal(d.can(u, action), row[i], u + ' ' + action));
  }
  assert.deepEqual(users.map((u) => d.levelOf(u)), ['owner', 'editor', 'viewer', null]);
  assert.deepEqual([d.canRead('vi'), d.canEdit('vi'), d.canShare('ed'), d.canRestore('ed'), d.canDelete('ed')], [true, false, false, true, false]);
});

test('P4-D3: assertCan answers a non-member with not_member (404) before a member without the right (403)', () => {
  const d = shared();
  for (const [action, row] of Object.entries(expected)) {
    users.forEach((u, i) => {
      if (row[i]) return assert.doesNotThrow(() => d.assertCan(u, action));
      assert.throws(() => d.assertCan(u, action), code(u === 'stranger' ? 'not_member' : 'forbidden'), u + ' ' + action);
    });
  }
});

test('share: adds a collaborator, changes a level (grant replaced), and a same-level re-grant is a no-op', () => {
  const d = doc();
  const t1 = new Date(T0.getTime() + 1000);
  assert.deepEqual(d.share('owner', 'u2', 'viewer', T0), { userId: 'u2', level: 'viewer', grantedAt: T0 });
  assert.equal(d.share('owner', 'u2', 'viewer', t1), null);
  assert.deepEqual(d.share('owner', 'u2', 'editor', t1), { userId: 'u2', level: 'editor', grantedAt: t1 });
  assert.deepEqual(d.collaborators, [{ userId: 'u2', level: 'editor', grantedAt: t1 }]);
  assert.deepEqual(d.pullEvents().map((e) => [e.type, e.userId, e.level || e.from + '>' + e.to]), [
    ['CollaboratorAdded', 'u2', 'viewer'],
    ['CollaboratorLevelChanged', 'u2', 'viewer>editor']
  ]);
});

test('share: the order is 404, 403, then the domain rules (owner, unknown level, no account)', () => {
  const d = shared();
  assert.throws(() => d.share('stranger', null, 'admin', T0), code('not_member'));
  assert.throws(() => d.share('ed', 'owner', 'editor', T0), code('forbidden'), 'an Editor sharing with the owner gets 403, not 400');
  assert.throws(() => d.share('vi', null, 'viewer', T0), code('forbidden'));
  assert.throws(() => d.share('owner', null, 'viewer', T0), (e) => code('no_account')(e) && e.message === 'No account with that email');
  assert.throws(() => d.share('owner', 'owner', 'editor', T0), code('share_with_owner'));
  assert.throws(() => d.share('owner', 'u9', 'owner', T0), code('invalid_level'));
  assert.throws(() => d.share('owner', 'u9', 'admin', T0), code('invalid_level'));
  assert.deepEqual(d.pullEvents(), [], 'a refused action emits nothing');
});

test('share: at most 50 collaborators; changing a level at the cap is still allowed', () => {
  const grants = Array.from({ length: MAX_COLLABORATORS - 1 }, (_, i) => ['u' + i, 'viewer']);
  const d = doc(grants);
  d.share('owner', 'u49', 'viewer', T0);
  assert.equal(d.collaborators.length, 50);
  assert.throws(() => d.share('owner', 'u50', 'viewer', T0), code('collaborator_cap'));
  assert.ok(d.share('owner', 'u0', 'editor', T0));
  assert.equal(d.collaborators.length, 50);
});

test('unshare: the owner removes a grant; a user without a grant is a no-op; the owner cannot be removed', () => {
  const d = shared();
  assert.throws(() => d.unshare('ed', 'vi', T0), code('forbidden'));
  assert.throws(() => d.unshare('stranger', 'vi', T0), code('not_member'));
  assert.throws(() => d.unshare('owner', 'owner', T0), code('cannot_remove_owner'));
  assert.equal(d.unshare('owner', 'nobody', T0), false);
  assert.deepEqual(d.pullEvents(), []);
  assert.equal(d.unshare('owner', 'vi', T0), true);
  assert.equal(d.levelOf('vi'), null);
  assert.deepEqual(d.pullEvents().map((e) => [e.type, e.actorId, e.userId, e.removedBy]), [['CollaboratorRemoved', 'owner', 'vi', 'owner']]);
});

test('leave: a collaborator leaves; the owner cannot (400, not 403); a non-member gets 404', () => {
  const d = shared();
  assert.throws(() => d.leave('owner', T0), code('owner_cannot_leave'));
  assert.throws(() => d.leave('stranger', T0), code('not_member'));
  assert.equal(d.leave('ed', T0), true);
  assert.equal(d.levelOf('ed'), null);
  assert.deepEqual(d.pullEvents().map((e) => [e.type, e.actorId, e.userId, e.removedBy]), [['CollaboratorRemoved', 'ed', 'ed', 'self']]);
});

test('delete: owner only, with an event', () => {
  const d = shared();
  assert.throws(() => d.delete('ed', T0), code('forbidden'));
  assert.throws(() => d.delete('vi', T0), code('forbidden'));
  assert.throws(() => d.delete('stranger', T0), code('not_member'));
  d.delete('owner', T0);
  assert.deepEqual(d.pullEvents().map((e) => [e.type, e.docId, e.actorId]), [['DocumentDeleted', 'd1', 'owner']]);
});
