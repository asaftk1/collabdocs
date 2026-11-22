// P5-D4 (5b), AC5: the dispatcher's map, one test per event type, on the in-memory real-time service. The
// `saved` hash comes from the write result (h1). An effect that throws is caught and logged, and the
// remaining events still run (the HTTP 200 for a committed write is proven in 5c, once wired).
const { test } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const events = require('../../src/domain/events');
const { createDispatcher } = require('../../src/application/dispatcher');
const { createMemoryRealtime } = require('../fakes/memory-realtime');

const at = new Date('2026-01-01T00:00:00.000Z');
const sha256 = (text) => crypto.createHash('sha256').update(text).digest('hex');
const saved = { id: 'd1', version: 4, content: 'text', title: 't' };

function setup(realtime = createMemoryRealtime()) {
  const lines = [];
  const log = { error: (msg, err) => lines.push({ msg, error: err && err.message }) };
  return { realtime, lines, dispatch: createDispatcher({ realtime, log }) };
}
const effects = (rt) => ({ broadcasts: rt.broadcasts, disconnects: rt.disconnectedFromDoc });

test('DocumentCreated: no effect', () => {
  const { realtime, dispatch } = setup();
  dispatch([events.documentCreated('d1', 'u1', at)], {});
  assert.deepEqual(effects(realtime), { broadcasts: [], disconnects: [] });
});

test('DocumentSaved: broadcast saved { docId, version, hash } with the hash of the written content', () => {
  const { realtime, dispatch } = setup();
  dispatch([events.documentSaved('d1', 'u1', at, { version: 4, revisionNumber: null })], { saved });
  assert.deepEqual(effects(realtime), {
    broadcasts: [{ docId: 'd1', event: 'saved', payload: { docId: 'd1', version: 4, hash: sha256('text') } }],
    disconnects: []
  });
  assert.deepEqual(Object.keys(realtime.broadcasts[0].payload), ['docId', 'version', 'hash'], 'payload exactly as in Phase 2');
});

test('DocumentRestored: broadcast saved with restored: true', () => {
  const { realtime, dispatch } = setup();
  dispatch([events.documentRestored('d1', 'u1', at, { restoredFrom: 1, revisionNumbers: [2, 3], version: 4 })], { saved });
  assert.deepEqual(effects(realtime), {
    broadcasts: [{ docId: 'd1', event: 'saved', payload: { docId: 'd1', version: 4, hash: sha256('text'), restored: true } }],
    disconnects: []
  });
});

test('CollaboratorAdded: no effect', () => {
  const { realtime, dispatch } = setup();
  dispatch([events.collaboratorAdded('d1', 'u1', at, { userId: 'u2', level: 'editor' })], {});
  assert.deepEqual(effects(realtime), { broadcasts: [], disconnects: [] });
});

test('CollaboratorLevelChanged: disconnect that member from the document', () => {
  const { realtime, dispatch } = setup();
  dispatch([events.collaboratorLevelChanged('d1', 'u1', at, { userId: 'u2', from: 'editor', to: 'viewer' })], {});
  assert.deepEqual(effects(realtime), { broadcasts: [], disconnects: [{ docId: 'd1', userId: 'u2' }] });
});

test('CollaboratorRemoved (by the owner or by leaving): disconnect that member from the document', () => {
  const { realtime, dispatch } = setup();
  dispatch([
    events.collaboratorRemoved('d1', 'u1', at, { userId: 'u2', removedBy: 'owner' }),
    events.collaboratorRemoved('d1', 'u3', at, { userId: 'u3', removedBy: 'self' })
  ], {});
  assert.deepEqual(effects(realtime), { broadcasts: [], disconnects: [{ docId: 'd1', userId: 'u2' }, { docId: 'd1', userId: 'u3' }] });
});

test('DocumentDeleted: disconnect everyone from the document', () => {
  const { realtime, dispatch } = setup();
  dispatch([events.documentDeleted('d1', 'u1', at)], {});
  assert.deepEqual(effects(realtime), { broadcasts: [], disconnects: [{ docId: 'd1', userId: undefined }] });
});

test('a throwing effect is caught and logged; dispatch does not throw and the next event still runs', () => {
  const realtime = createMemoryRealtime();
  realtime.broadcastToDoc = () => {
    throw new Error('socket layer broke');
  };
  const { lines, dispatch } = setup(realtime);
  assert.doesNotThrow(() => dispatch([
    events.documentSaved('d1', 'u1', at, { version: 4, revisionNumber: null }),
    events.documentDeleted('d1', 'u1', at)
  ], { saved }));
  assert.deepEqual(lines, [{ msg: 'effect failed: DocumentSaved on document d1', error: 'socket layer broke' }]);
  assert.deepEqual(realtime.disconnectedFromDoc, [{ docId: 'd1', userId: undefined }]);
});

test('the tests above cover every domain event type (seven, P4-D6)', () => {
  const { realtime, dispatch } = setup();
  const values = { version: 1, revisionNumber: null, userId: 'u2', level: 'editor', from: 'editor', to: 'viewer', removedBy: 'self', restoredFrom: 1, revisionNumbers: [] };
  const types = Object.values(events).map((make) => make('d1', 'u1', at, values).type).sort();
  assert.deepEqual(types, ['CollaboratorAdded', 'CollaboratorLevelChanged', 'CollaboratorRemoved', 'DocumentCreated', 'DocumentDeleted', 'DocumentRestored', 'DocumentSaved']);
  // An event the map does not know has no effect and no error (none exists today).
  assert.doesNotThrow(() => dispatch([{ type: 'Unknown', docId: 'd1' }], {}));
  assert.deepEqual(effects(realtime), { broadcasts: [], disconnects: [] });
});
