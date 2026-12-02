// 2f-4 (P2-F1 U18): Document.persistLive. No rights check and no version argument; every other invariant holds.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { Document, MAX_CONTENT_BYTES, CHECKPOINT_INTERVAL_MS, SAVER_CHANGE_FLOOR_MS } = require('../../src/domain/document');
const { DomainError } = require('../../src/domain/errors');

const T0 = new Date('2026-12-01T10:00:00Z');
const at = (ms) => new Date(T0.getTime() + ms);
const code = (c, reason) => (err) => err instanceof DomainError && err.code === c && (reason === undefined || (err.details && err.details.reason) === reason);
const state = (over) => ({
  id: 'd1', title: 'Plan', ownerId: 'owner', content: 'old', version: 5, createdAt: T0, updatedAt: T0, collaborators: [],
  lastRevisionNumber: null, lastRevisionAt: null, lastRevisionVersion: null, lastSavedBy: 'owner', ...over
});

test('persistLive: any user id works (no rights check), the version goes up by 1, one DocumentSaved event', () => {
  const d = Document.load(state());
  const rows = d.persistLive('stranger-who-lost-access', 'new', at(1000));
  assert.deepEqual([d.content, d.version, d.lastSavedBy, d.updatedAt.getTime()], ['new', 6, 'stranger-who-lost-access', at(1000).getTime()]);
  assert.deepEqual(rows, []);
  const events = d.pullEvents();
  assert.equal(events.length, 1);
  assert.equal(events[0].type, 'DocumentSaved');
  assert.equal(events[0].docId, 'd1');
});

test('persistLive: the revision rules of save() (10 minutes, saver change after the 1 minute floor, never version 1)', () => {
  const a = Document.load(state({ lastRevisionNumber: 1, lastRevisionAt: T0, lastRevisionVersion: 3 }));
  assert.deepEqual(a.persistLive('owner', 'x', at(CHECKPOINT_INTERVAL_MS - 1)), [], 'same saver, too early');
  const b = Document.load(state({ lastRevisionNumber: 1, lastRevisionAt: T0, lastRevisionVersion: 3 }));
  const rows = b.persistLive('owner', 'x', at(CHECKPOINT_INTERVAL_MS));
  assert.deepEqual(rows.map((r) => [r.kind, r.number, r.content, r.savedBy, r.docVersion]), [['checkpoint', 2, 'old', 'owner', 5]]);
  const c = Document.load(state({ lastRevisionNumber: 1, lastRevisionAt: T0, lastRevisionVersion: 3 }));
  assert.deepEqual(c.persistLive('ed', 'x', at(SAVER_CHANGE_FLOOR_MS - 1)), [], 'another saver before the floor');
  const e = Document.load(state({ lastRevisionNumber: 1, lastRevisionAt: T0, lastRevisionVersion: 3 }));
  assert.equal(e.persistLive('ed', 'x', at(SAVER_CHANGE_FLOOR_MS)).length, 1, 'another saver after the floor');
  const first = Document.load(state({ version: 1 }));
  assert.deepEqual(first.persistLive('ed', 'x', at(CHECKPOINT_INTERVAL_MS * 5)), [], 'never at version 1');
});

test('persistLive: the size limit counts UTF-8 bytes', () => {
  assert.equal(MAX_CONTENT_BYTES, 102400);
  const ok = Document.load(state());
  ok.persistLive('u', 'a'.repeat(MAX_CONTENT_BYTES), at(1));
  assert.equal(ok.version, 6);
  const over = Document.load(state());
  assert.throws(() => over.persistLive('u', 'a'.repeat(MAX_CONTENT_BYTES + 1), at(1)), code('limit_reached', 'content_too_large'));
  const multi = Document.load(state());
  assert.throws(() => multi.persistLive('u', 'é'.repeat(MAX_CONTENT_BYTES / 2 + 1), at(1)), code('limit_reached', 'content_too_large'), '51,201 characters of 2 bytes');
  assert.equal(over.version, 5, 'a refused persist changes nothing');
  assert.deepEqual(over.pullEvents(), []);
});

test('persistLive: the version limit and the argument checks', () => {
  const full = Document.load(state({ version: 2147483647 }));
  assert.throws(() => full.persistLive('u', 'x', at(1)), code('limit_reached', undefined));
  const d = Document.load(state());
  assert.throws(() => d.persistLive('u', 5, at(1)), TypeError);
  assert.throws(() => d.persistLive('', 'x', at(1)), TypeError);
  assert.throws(() => d.persistLive('u', 'x', 'now'), TypeError);
  assert.throws(() => d.persistLive('u', 'x', new Date(NaN)), TypeError);
});
