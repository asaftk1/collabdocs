// 2f-6 fix: PUT and restore are serialized per document on one replica. Before the fix two of them interleaving let the
// first one's drop or release close the document under the second, which threw "not open" and answered 503, where the
// contract says a stale write gets 409. In-memory storage with a storage that yields on every read (so the calls
// really interleave) and the real Yjs engine.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const Y = require('yjs');
const { createMemoryStorage, createFakeClock } = require('../fakes/memory-storage');
const { createMemoryRealtime } = require('../fakes/memory-realtime');
const { createApplication } = require('../../src/application');
const { createYjsEngine } = require('../../src/infrastructure/adapters/yjs');

const MIN = 60 * 1000;
const yield1 = () => new Promise((resolve) => setImmediate(resolve));

async function world({ failLoadOnce } = {}) {
  let onFlushRead = null; // armed by a test: runs once, inside the next loadCollab
  let gate = null; // a promise the next loadCollab waits for (a PUT held inside its flush)
  const clock = createFakeClock();
  const storage = createMemoryStorage({ clock });
  const id = crypto.randomUUID();
  await storage.users.createIfAbsent({ id, email: `u-${id}@example.test`, workosUserId: 'w' + id });
  const docId = crypto.randomUUID();
  await storage.documents.create({ id: docId, title: 't', ownerId: id, now: new Date(clock.now()) });
  let failures = failLoadOnce ? 1 : 0;
  const documents = {
    ...storage.documents,
    loadCollab: async (...args) => {
      await yield1();
      if (gate) { const g = gate; gate = null; await g; }
      if (onFlushRead) { const hook = onFlushRead; onFlushRead = null; hook(); }
      if (failures > 0) { failures--; throw new Error('storage blip'); }
      return storage.documents.loadCollab(...args);
    },
    load: async (...args) => { await yield1(); return storage.documents.load(...args); }
  };
  const collab = createYjsEngine();
  const closed = [];
  const realClose = collab.close;
  collab.close = (docId) => { closed.push(docId); return realClose(docId); };
  const app = createApplication({
    documents, revisions: storage.revisions, users: storage.users, sessions: storage.sessions,
    realtime: createMemoryRealtime(), collab, now: () => new Date(clock.now()), log: { error: () => {} }
  });
  return { clock, storage, owner: id, docId, app, collab, closed, arm: (fn) => { onFlushRead = fn; }, holdNextRead: (promise) => { gate = promise; } };
}

const outcome = (p) => p.then((v) => ({ ok: v }), (e) => ({ code: e.code || e.message }));

test('PUT: N concurrent PUTs on one version and one replica end with exactly one 200 and N-1 conflicts, never "not open"', async () => {
  for (let round = 0; round < 10; round++) {
    const w = await world();
    const results = await Promise.all(Array.from({ length: 8 }, (_, i) => outcome(w.app.saveDocument({ userId: w.owner, docId: w.docId, content: 'writer ' + i, version: 1 }))));
    assert.equal(results.filter((r) => r.ok).length, 1, JSON.stringify(results));
    assert.deepEqual([...new Set(results.filter((r) => !r.ok).map((r) => r.code))], ['conflict'], JSON.stringify(results));
    const stored = await w.storage.documents.load(w.docId);
    assert.equal(stored.version, 2);
    assert.equal(w.collab.openCount(), 0, 'the document left memory');
  }
});

test('restore: concurrent restores of one version end with one success and the rest conflicts, never "not open"', async () => {
  for (let round = 0; round < 10; round++) {
    const w = await world();
    // version 2 holds 'one'; a PUT then creates checkpoint 1 = 'one' (10 minutes later) and version 3 holds 'two'
    await w.app.saveDocument({ userId: w.owner, docId: w.docId, content: 'one', version: 1 });
    w.clock.advance(11 * MIN);
    await w.app.saveDocument({ userId: w.owner, docId: w.docId, content: 'two', version: 2 });
    const revs = await w.storage.revisions.list(w.docId);
    assert.ok(revs.length >= 1, 'a revision to restore exists');
    const number = revs[revs.length - 1].number;
    const results = await Promise.all(Array.from({ length: 6 }, () => outcome(w.app.restoreRevision({ userId: w.owner, docId: w.docId, number, version: 3 }))));
    assert.equal(results.filter((r) => r.ok).length, 1, JSON.stringify(results));
    assert.deepEqual([...new Set(results.filter((r) => !r.ok).map((r) => r.code))], ['conflict'], JSON.stringify(results));
    assert.equal((await w.storage.documents.load(w.docId)).version, 4);
  }
});

test('a queued call runs its whole path again: the second PUT sees the first one\'s version (a stale one is a conflict with currentVersion 2)', async () => {
  const w = await world();
  const [a, b] = await Promise.all([
    outcome(w.app.saveDocument({ userId: w.owner, docId: w.docId, content: 'A', version: 1 })),
    outcome(w.app.saveDocument({ userId: w.owner, docId: w.docId, content: 'B', version: 1 }))
  ]);
  assert.equal(a.ok.content, 'A');
  assert.equal(b.code, 'conflict');
  assert.equal((await w.storage.documents.load(w.docId)).content, 'A');
});

test('a throw in one PUT (a storage error) frees its slot: the queued PUT still runs', async () => {
  const w = await world({ failLoadOnce: true });
  const [a, b] = await Promise.all([
    outcome(w.app.saveDocument({ userId: w.owner, docId: w.docId, content: 'A', version: 1 })),
    outcome(w.app.saveDocument({ userId: w.owner, docId: w.docId, content: 'B', version: 1 }))
  ]);
  assert.equal(a.ok, undefined, 'the first call failed on the storage blip');
  assert.equal(b.ok.content, 'B', 'the queued call ran and succeeded: ' + JSON.stringify([a, b]));
});

test('different documents are not serialized against each other', async () => {
  const w = await world();
  const other = crypto.randomUUID();
  await w.storage.documents.create({ id: other, title: 't2', ownerId: w.owner, now: new Date(w.clock.now()) });
  const results = await Promise.all([
    outcome(w.app.saveDocument({ userId: w.owner, docId: w.docId, content: 'A', version: 1 })),
    outcome(w.app.saveDocument({ userId: w.owner, docId: other, content: 'B', version: 1 }))
  ]);
  assert.deepEqual(results.map((r) => Boolean(r.ok)), [true, true]);
});

test('U19: a release that fires while a PUT is between its flush reads waits its turn: the PUT succeeds, then the release finds nothing', async () => {
  const w = await world();
  // The document is open on this replica with nobody connected (a client synced and left): the loop may release it at any time.
  const synced = await w.app.syncDocument({ docId: w.docId, stateVector: Y.encodeStateVector(new Y.Doc()) });
  assert.equal(synced.ok, true);
  assert.equal(w.collab.openCount(), 1);
  let released = null;
  w.arm(() => { released = outcome(w.app.releaseDocument({ docId: w.docId })); }); // fires inside the PUT's flush
  const put = await outcome(w.app.saveDocument({ userId: w.owner, docId: w.docId, content: 'A', version: 1 }));
  assert.ok(released, 'the release fired during the PUT');
  assert.equal(put.ok && put.ok.content, 'A', 'the PUT was not broken by the release: ' + JSON.stringify(put));
  assert.deepEqual(await released, { ok: { released: false, compacted: false } }, 'the release ran after the PUT and found the document already gone');
  assert.equal(w.collab.openCount(), 0);
  assert.equal((await w.storage.documents.load(w.docId)).version, 2);
});

test('U18: a persist tick that finds the lineage changed elsewhere waits for the PUT in flight before it drops and reopens the document', async () => {
  const w = await world();
  const synced = await w.app.syncDocument({ docId: w.docId, stateVector: Y.encodeStateVector(new Y.Doc()) });
  assert.equal(synced.ok, true);
  // Another replica compacts the document: its generation moves on, this replica's open copy is now stale.
  const seed = createYjsEngine().seed('', 1);
  const stale = await w.storage.documents.loadCollab(w.docId);
  assert.ok(await w.storage.documents.compact({ id: w.docId, expectedVersion: stale.version, expectedGeneration: stale.generation, ydoc: seed }));
  w.closed.length = 0;
  let release;
  w.holdNextRead(new Promise((resolve) => { release = resolve; })); // the PUT's flush read waits here
  const put = outcome(w.app.saveDocument({ userId: w.owner, docId: w.docId, content: 'A', version: 1 }));
  for (let i = 0; i < 5; i++) await yield1(); // the PUT is inside its flush now
  const tick = outcome(w.app.persistDocument({ docId: w.docId, savedBy: null }));
  for (let i = 0; i < 10; i++) await yield1(); // the tick has read the store and found the lineage changed
  assert.deepEqual(w.closed, [], 'the tick did not close the document under the PUT in flight');
  release();
  const p = await put;
  assert.equal(p.ok && p.ok.content, 'A', 'the PUT succeeded: ' + JSON.stringify(p));
  const t = await tick;
  assert.ok(t.ok, 'the tick finished without an error: ' + JSON.stringify(t));
});
