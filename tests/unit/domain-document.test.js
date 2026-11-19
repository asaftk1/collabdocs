// Phase 4 AC2, AC5 (domain side), AC6: Document invariants, save (with the P4-D4 2b revision triggers),
// restore and events, with plain values only (NFR2).
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { Document, CHECKPOINT_INTERVAL_MS, SAVER_CHANGE_FLOOR_MS } = require('../../src/domain/document');
const { Revision } = require('../../src/domain/revision');
const { DomainError } = require('../../src/domain/errors');

const T0 = new Date('2026-11-19T10:00:00Z');
const at = (ms) => new Date(T0.getTime() + ms);
const MIN = 60 * 1000;
const MAX = 2147483647;
const code = (c) => (err) => err instanceof DomainError && err.code === c;

const state = (over) => ({
  id: 'd1',
  title: 'Plan',
  ownerId: 'owner',
  content: 'good text',
  version: 5,
  createdAt: T0,
  updatedAt: T0,
  collaborators: [{ userId: 'ed', level: 'editor', grantedAt: T0 }, { userId: 'vi', level: 'viewer', grantedAt: T0 }],
  lastRevisionNumber: null,
  lastRevisionAt: null,
  lastRevisionVersion: null,
  lastSavedBy: 'owner',
  ...over
});

test('AC2: a valid state loads; the constants are the approved ones', () => {
  const d = Document.load(state());
  assert.deepEqual([d.id, d.title, d.ownerId, d.content, d.version, d.lastSavedBy], ['d1', 'Plan', 'owner', 'good text', 5, 'owner']);
  assert.equal(CHECKPOINT_INTERVAL_MS, 10 * MIN);
  assert.equal(SAVER_CHANGE_FLOOR_MS, MIN);
});

test('AC2: every invariant of a loaded Document throws invalid_stored_state', () => {
  const grant = (userId, level = 'viewer') => ({ userId, level, grantedAt: T0 });
  const bad = {
    id: { id: '' },
    titleEmpty: { title: '' },
    titleNotTrimmed: { title: ' Plan' },
    titleTooLong: { title: 'x'.repeat(201) },
    owner: { ownerId: null },
    content: { content: undefined },
    version0: { version: 0 },
    versionOver: { version: MAX + 1 },
    versionFraction: { version: 2.5 },
    createdAt: { createdAt: 'yesterday' },
    collaboratorsNotArray: { collaborators: null },
    ownerAsCollaborator: { collaborators: [grant('owner')] },
    duplicate: { collaborators: [grant('u1'), grant('u1', 'editor')] },
    levelOwner: { collaborators: [grant('u1', 'owner')] },
    levelUnknown: { collaborators: [grant('u1', 'admin')] },
    over50: { collaborators: Array.from({ length: 51 }, (_, i) => grant('u' + i)) },
    summaryHalf: { lastRevisionNumber: 1 },
    summaryVersionAhead: { lastRevisionNumber: 1, lastRevisionAt: T0, lastRevisionVersion: 6 },
    lastSavedBy: { lastSavedBy: '' },
    updatedAt: { updatedAt: new Date('nope') },
    collaboratorNull: { collaborators: [null] },
    grantedAt: { collaborators: [{ userId: 'u1', level: 'viewer', grantedAt: 'today' }] },
    summaryVersionWithoutNumber: { lastRevisionVersion: 2 },
    summaryAtWithoutNumber: { lastRevisionAt: T0 },
    lastRevisionAt: { lastRevisionNumber: 1, lastRevisionAt: new Date('nope'), lastRevisionVersion: 2 }
  };
  for (const [name, over] of Object.entries(bad)) {
    assert.throws(() => Document.load(state(over)), code('invalid_stored_state'), name);
  }
  assert.throws(() => Document.load(null), code('invalid_stored_state'));
  assert.doesNotThrow(() => Document.load(state({ version: MAX, lastSavedBy: null })));
});

test('AC2: create checks the title (400 codes), starts empty at version 1, and emits DocumentCreated', () => {
  assert.throws(() => Document.create({ id: 'd2', title: ' \u3000 ', creatorId: 'owner', now: T0 }), code('title_required'));
  assert.throws(() => Document.create({ id: 'd2', title: 'x'.repeat(201), creatorId: 'owner', now: T0 }), code('title_too_long'));
  const d = Document.create({ id: 'd2', title: '  New  ', creatorId: 'owner', now: T0 });
  assert.deepEqual([d.title, d.content, d.version, d.collaborators.length, d.lastRevisionNumber], ['New', '', 1, 0, null]);
  assert.deepEqual(d.pullEvents().map((e) => ({ ...e })), [{ type: 'DocumentCreated', docId: 'd2', actorId: 'owner', occurredAt: T0 }]);
  assert.deepEqual(d.pullEvents(), [], 'pullEvents clears the list');
});

test('save: checks in order access (404), edit right (403), stale version (409), version limit (503)', () => {
  const d = Document.load(state());
  assert.throws(() => d.save('stranger', 'x', 1, T0), code('not_member'));
  assert.throws(() => d.save('vi', 'x', 1, T0), code('forbidden'));
  assert.throws(() => d.save('ed', 'x', 4, T0), (e) => code('stale_version')(e) && e.details.currentVersion === 5);
  const atLimit = Document.load(state({ version: MAX }));
  assert.throws(() => atLimit.save('owner', 'x', MAX - 1, T0), code('stale_version'));
  assert.throws(() => atLimit.save('owner', 'x', MAX, T0), code('limit_reached'));
  assert.equal(atLimit.version, MAX);
  assert.deepEqual([d.content, d.version], ['good text', 5], 'a refused save changes nothing');
  assert.deepEqual(d.pullEvents(), []);
});

test('save: an accepted save sets the text, adds 1 to version, and emits DocumentSaved', () => {
  const d = Document.load(state());
  assert.deepEqual(d.save('ed', 'new', 5, at(MIN / 2)), []);
  assert.deepEqual([d.content, d.version, d.lastSavedBy, d.updatedAt.getTime()], ['new', 6, 'ed', at(MIN / 2).getTime()]);
  assert.deepEqual(d.pullEvents().map((e) => [e.type, e.actorId, e.version, e.revisionNumber]), [['DocumentSaved', 'ed', 6, null]]);
});

test('P4-D4 2b time trigger: the replaced text is recorded once the last revision (or creation) is 10 minutes old', () => {
  const early = Document.load(state());
  assert.deepEqual(early.save('owner', 'v6', 5, at(10 * MIN - 1)), [], 'same saver, 1 ms before 10 minutes');
  const d = Document.load(state());
  const [rev] = d.save('owner', 'v6', 5, at(10 * MIN));
  assert.ok(rev instanceof Revision);
  assert.deepEqual({ ...rev }, {
    docId: 'd1', number: 1, content: 'good text', savedBy: 'owner', kind: 'checkpoint', restoredFrom: null, docVersion: 5, createdAt: at(10 * MIN)
  });
  assert.deepEqual([d.lastRevisionNumber, d.lastRevisionVersion, d.lastRevisionAt.getTime()], [1, 5, at(10 * MIN).getTime()]);
  assert.equal(d.pullEvents()[0].revisionNumber, 1);
  // The age now counts from that revision, not from creation.
  assert.deepEqual(d.save('owner', 'v7', 6, at(19 * MIN)), []);
  assert.equal(d.save('owner', 'v8', 7, at(20 * MIN))[0].number, 2);
});

test('P4-D4 2b change of saver: recorded after the 1-minute floor, holding the previous saver as author', () => {
  const tooSoon = Document.load(state());
  assert.deepEqual(tooSoon.save('ed', 'bad', 5, at(MIN - 1)), []);
  const d = Document.load(state());
  const [rev] = d.save('ed', 'bad', 5, at(MIN));
  assert.deepEqual([rev.content, rev.savedBy, rev.docVersion], ['good text', 'owner', 5]);
  const unknownAuthor = Document.load(state({ lastSavedBy: null }));
  assert.equal(unknownAuthor.save('owner', 'x', 5, at(MIN)).length, 1, 'a deleted last saver counts as a different saver');
});

test('P4-D4 2b: never version 1, and never a version the last revision already holds', () => {
  const fresh = Document.load(state({ content: '', version: 1, lastSavedBy: 'owner' }));
  assert.deepEqual(fresh.save('ed', 'first', 1, at(60 * MIN)), []);
  const held = Document.load(state({ lastRevisionNumber: 4, lastRevisionAt: T0, lastRevisionVersion: 5 }));
  assert.deepEqual(held.save('ed', 'x', 5, at(60 * MIN)), []);
});

test('AC5 restore: records the current text first (before_restore), then the restore; sets the text', () => {
  const d = Document.load(state({ lastRevisionNumber: 2, lastRevisionAt: T0, lastRevisionVersion: 3, lastSavedBy: 'ed' }));
  const old = new Revision({ docId: 'd1', number: 1, content: 'old text', savedBy: 'owner', kind: 'checkpoint', restoredFrom: null, docVersion: 2, createdAt: T0 });
  const rows = d.restore('ed', old, 5, at(MIN));
  assert.deepEqual(rows.map((r) => [r.number, r.kind, r.content, r.savedBy, r.restoredFrom, r.docVersion]), [
    [3, 'before_restore', 'good text', 'ed', null, 5],
    [4, 'restore', 'old text', 'ed', 1, 6]
  ]);
  assert.deepEqual([d.content, d.version, d.lastSavedBy, d.lastRevisionNumber, d.lastRevisionVersion], ['old text', 6, 'ed', 4, 6]);
  assert.deepEqual(d.pullEvents().map((e) => [e.type, e.restoredFrom, e.revisionNumbers, e.version]), [['DocumentRestored', 1, [3, 4], 6]]);
  // Right after a restore the last revision holds the current version: no duplicate on the next save or restore.
  assert.deepEqual(d.save('owner', 'later', 6, at(30 * MIN)), []);
  const again = Document.load(state({ version: 6, lastRevisionNumber: 4, lastRevisionAt: T0, lastRevisionVersion: 6 }));
  assert.deepEqual(again.restore('owner', old, 6, at(MIN)).map((r) => r.kind), ['restore']);
});

test('AC5 restore: Owner and Editor only; stale version is 409; the limit is 503; the revision must be this document\'s', () => {
  const d = Document.load(state({ lastRevisionNumber: 1, lastRevisionAt: T0, lastRevisionVersion: 2 }));
  const r1 = new Revision({ docId: 'd1', number: 1, content: 'old', savedBy: null, kind: 'baseline', restoredFrom: null, docVersion: 2, createdAt: T0 });
  assert.throws(() => d.restore('stranger', r1, 5, T0), code('not_member'));
  assert.throws(() => d.restore('vi', r1, 5, T0), code('forbidden'));
  assert.throws(() => d.restore('ed', r1, 4, T0), code('stale_version'));
  const atLimit = Document.load(state({ version: MAX, lastRevisionNumber: 1, lastRevisionAt: T0, lastRevisionVersion: 2 }));
  assert.throws(() => atLimit.restore('ed', r1, MAX, T0), code('limit_reached'));
  const other = new Revision({ docId: 'd9', number: 1, content: 'x', savedBy: null, kind: 'baseline', restoredFrom: null, docVersion: 2, createdAt: T0 });
  assert.throws(() => d.restore('ed', other, 5, T0), TypeError);
  assert.equal(d.content, 'good text');
  assert.deepEqual(d.pullEvents(), []);
});

test('toRecord: the aggregate\'s own fields as plain data (copies), without grants or the revision summary', () => {
  const d = Document.load(state());
  const r = d.toRecord();
  assert.deepEqual(r, { id: 'd1', title: 'Plan', ownerId: 'owner', content: 'good text', version: 5, createdAt: T0, updatedAt: T0 });
  r.createdAt.setTime(0);
  assert.equal(d.createdAt.getTime(), T0.getTime());
});

test('the aggregate cannot be changed from outside: getters return copies', () => {
  const d = Document.load(state());
  d.updatedAt.setTime(0);
  assert.equal(d.updatedAt.getTime(), T0.getTime());
  assert.throws(() => d.collaborators.push({ userId: 'x', level: 'editor', grantedAt: T0 }), TypeError);
  d.version = 99; // a getter without a setter: ignored outside strict mode
  assert.equal(d.version, 5);
});

test('P4-D6 6c: each of the seven events carries exactly its approved keys (ids and small values, no text, title or email)', () => {
  const base = ['type', 'docId', 'actorId', 'occurredAt'];
  const keys = {
    DocumentCreated: [],
    DocumentSaved: ['version', 'revisionNumber'],
    CollaboratorAdded: ['userId', 'level'],
    CollaboratorLevelChanged: ['userId', 'from', 'to'],
    CollaboratorRemoved: ['userId', 'removedBy'],
    DocumentRestored: ['restoredFrom', 'revisionNumbers', 'version'],
    DocumentDeleted: []
  };
  const d = Document.create({ id: 'd3', title: 'T', creatorId: 'owner', now: T0 });
  d.save('owner', 'a', 1, at(MIN));
  d.share('owner', 'ed', 'viewer', T0);
  d.share('owner', 'ed', 'editor', T0);
  d.save('ed', 'b', 2, at(20 * MIN));
  const [rev] = d.save('owner', 'c', 3, at(40 * MIN));
  d.restore('ed', rev, 4, at(41 * MIN));
  d.unshare('owner', 'ed', T0);
  d.delete('owner', T0);
  const seen = d.pullEvents();
  assert.deepEqual([...new Set(seen.map((e) => e.type))].sort(), Object.keys(keys).sort());
  for (const e of seen) {
    assert.ok(Object.isFrozen(e), e.type);
    assert.deepEqual(Object.keys(e).sort(), [...base, ...keys[e.type]].sort(), e.type);
  }
});
