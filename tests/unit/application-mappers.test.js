// P5-D2 (5b): the six mappers of src/application/mappers.js. Exact JSON bytes (key order included, the same
// order tests/unit/golden-shapes.test.js pins on the HTTP path), dates as ISO strings, plain output (AC2),
// and NFR2: an input with extra or renamed domain fields gives the same output.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const m = require('../../src/application/mappers');
const { assertPlain } = require('../helpers/application');

const at = new Date('2026-01-01T00:00:00.000Z');
const later = new Date('2026-01-01T00:10:00.000Z');
const doc = { id: 'd1', title: 'T', content: 'c', version: 3, createdAt: at, updatedAt: later };
const grant = { userId: 'u2', email: 'e@x.test', level: 'editor', grantedAt: at };
const rev = { number: 2, kind: 'checkpoint', restoredFrom: null, docVersion: 3, createdAt: later, savedBy: 'u1', content: 'old' };
// Fields a domain object or a storage row carries that must never reach the API.
const extra = { ownerId: 'u1', lastSavedBy: 'u1', collaborators: [], someNewField: 'x', docId: 'd1' };

const cases = [
  ['toDocument', () => m.toDocument(doc), () => m.toDocument({ ...extra, ...doc }),
    '{"id":"d1","title":"T","content":"c","version":3,"createdAt":"2026-01-01T00:00:00.000Z","updatedAt":"2026-01-01T00:10:00.000Z"}'],
  ['toListItem', () => m.toListItem(doc), () => m.toListItem({ ...extra, ...doc }),
    '{"id":"d1","title":"T","updatedAt":"2026-01-01T00:10:00.000Z"}'],
  ['toMyAccess', () => m.toMyAccess('viewer'), () => m.toMyAccess('viewer'),
    '{"level":"viewer"}'],
  ['toAccessEntry', () => m.toAccessEntry(grant), () => m.toAccessEntry({ ...extra, ...grant }),
    '{"userId":"u2","email":"e@x.test","level":"editor","grantedAt":"2026-01-01T00:00:00.000Z"}'],
  ['toRevisionSummary', () => m.toRevisionSummary(rev, 'u1'), () => m.toRevisionSummary({ ...extra, ...rev }, 'u1'),
    '{"number":2,"kind":"checkpoint","restoredFrom":null,"docVersion":3,"createdAt":"2026-01-01T00:10:00.000Z","byMe":true}'],
  ['toRevisionDetail', () => m.toRevisionDetail(rev, 'u9'), () => m.toRevisionDetail({ ...extra, ...rev }, 'u9'),
    '{"number":2,"kind":"checkpoint","restoredFrom":null,"docVersion":3,"createdAt":"2026-01-01T00:10:00.000Z","byMe":false,"content":"old"}']
];

for (const [name, plainCall, extraCall, bytes] of cases) {
  test(`${name}: exact JSON, plain output, extra input fields ignored (NFR2)`, () => {
    const out = plainCall();
    assert.equal(JSON.stringify(out), bytes);
    assertPlain(out);
    assert.equal(JSON.stringify(extraCall()), bytes, 'extra fields reached the output');
  });
}

test('every mapper is covered (six views, P5-D2)', () => {
  assert.deepEqual(Object.keys(m).sort(), cases.map((c) => c[0]).sort());
});
