// Phase 4 AC2, AC6: the value objects and the Revision entity, with plain values only (NFR2).
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { Title, TITLE_MAX, TITLE_TRIM_CHARS } = require('../../src/domain/title');
const { AccessLevel } = require('../../src/domain/access-level');
const { Revision } = require('../../src/domain/revision');
const { DomainError, CODES } = require('../../src/domain/errors');
const events = require('../../src/domain/events');
const titleCases = require('../contract/title-cases');

const code = (c) => (err) => err instanceof DomainError && err.code === c;

test('Title: the shared case table (create and stored form)', () => {
  assert.equal(TITLE_MAX, 200);
  assert.ok(titleCases.length >= 15);
  for (const c of titleCases) {
    if (CODES.includes(c.of)) {
      assert.throws(() => Title.of(c.value), code(c.of), c.name);
    } else {
      assert.equal(Title.of(c.value).value, c.of, c.name);
    }
    if (c.validStored) {
      assert.equal(Title.fromStored(c.value).value, c.value, c.name);
    } else {
      assert.throws(() => Title.fromStored(c.value), code('invalid_stored_state'), c.name);
    }
  }
});

test('Title: the exact Phase 2 message, a non-string is "Title is required", and the value is frozen', () => {
  assert.throws(() => Title.of('  '), { message: 'Title is required' });
  assert.throws(() => Title.of(undefined), code('title_required'));
  assert.throws(() => Title.of(42), code('title_required'));
  assert.throws(() => Title.of('x'.repeat(201)), { message: 'Title is too long' });
  assert.throws(() => Title.fromStored(null), code('invalid_stored_state'));
  assert.ok(Object.isFrozen(Title.of('a')));
});

test('Title: the written-out trim set equals exactly what String.prototype.trim() removes', () => {
  // Every character trim() removes (WhiteSpace and LineTerminator) is in the BMP, so the BMP is the whole search.
  const set = new Set(TITLE_TRIM_CHARS);
  const removed = [];
  for (let cp = 0; cp <= 0xffff; cp++) {
    const ch = String.fromCharCode(cp);
    if (ch.trim() === '') removed.push(ch);
  }
  assert.deepEqual([...set].sort(), removed.sort());
  assert.equal(set.size, TITLE_TRIM_CHARS.length, 'no duplicates in the set');
});

test('AccessLevel: only editor and viewer are grantable; owner or anything unknown is invalid_level', () => {
  assert.equal(AccessLevel.grantable('editor'), 'editor');
  assert.equal(AccessLevel.grantable('viewer'), 'viewer');
  for (const bad of ['owner', 'admin', 'Editor', '', null, undefined, 1]) {
    assert.throws(() => AccessLevel.grantable(bad), (err) => code('invalid_level')(err) && err.message === 'Level must be editor or viewer');
  }
  assert.throws(() => AccessLevel.allows('owner', 'rename'), TypeError);
  assert.equal(AccessLevel.allows(null, 'read'), false);
});

const revisionState = (over) => ({
  docId: 'd1',
  number: 3,
  content: 'text',
  savedBy: 'u1',
  kind: 'checkpoint',
  restoredFrom: null,
  docVersion: 5,
  createdAt: new Date('2026-11-19T10:00:00Z'),
  ...over
});

test('Revision: valid revisions are frozen; restoredFrom only on restore and below its own number', () => {
  const r = new Revision(revisionState());
  assert.ok(Object.isFrozen(r));
  assert.equal(new Revision(revisionState({ savedBy: null })).savedBy, null);
  assert.equal(new Revision(revisionState({ kind: 'restore', restoredFrom: 2 })).restoredFrom, 2);
  assert.equal(new Revision(revisionState({ kind: 'baseline', number: 1 })).kind, 'baseline');
});

test('Revision: every invariant throws invalid_stored_state', () => {
  const bad = {
    docId: { docId: '' },
    number0: { number: 0 },
    numberFraction: { number: 1.5 },
    content: { content: null },
    savedBy: { savedBy: '' },
    kind: { kind: 'snapshot' },
    restoredFromMissing: { kind: 'restore', restoredFrom: null },
    restoredFromSelf: { kind: 'restore', restoredFrom: 3 },
    restoredFromOnCheckpoint: { restoredFrom: 1 },
    docVersion: { docVersion: 0 },
    createdAt: { createdAt: new Date('nope') }
  };
  for (const [name, over] of Object.entries(bad)) {
    assert.throws(() => new Revision(revisionState(over)), code('invalid_stored_state'), name);
  }
});

test('DomainError: only known codes; events are frozen plain objects', () => {
  assert.throws(() => new DomainError('teapot', 'x'), TypeError);
  const at = new Date('2026-11-19T10:00:00Z');
  const e = events.collaboratorAdded('d1', 'u1', at, { userId: 'u2', level: 'viewer' });
  assert.ok(Object.isFrozen(e));
  assert.deepEqual({ ...e }, { type: 'CollaboratorAdded', docId: 'd1', actorId: 'u1', occurredAt: at, userId: 'u2', level: 'viewer' });
});
