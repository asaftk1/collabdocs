// T-U4 (2f-4, P2-F1, P2-F3): the collaborative use cases U16-U19 and PUT/restore/delete as flush-then-replace, on the
// in-memory storage and the real Yjs engine. A "replica" is one createApplication with its own engine and gateway;
// two replicas share ONE storage, like the two app containers share Postgres. Real Y.Doc objects play the clients.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const Y = require('yjs');
const { createMemoryStorage, createFakeClock } = require('../fakes/memory-storage');
const { createMemoryRealtime } = require('../fakes/memory-realtime');
const { createApplication } = require('../../src/application');
const { createYjsEngine } = require('../../src/infrastructure/adapters/yjs');
const { rejectsWith } = require('../helpers/application');

const sha = (t) => crypto.createHash('sha256').update(t).digest('hex');
const MIN = 60 * 1000;

async function world() {
  const clock = createFakeClock();
  const storage = createMemoryStorage({ clock });
  const mkUser = async (n) => {
    const id = crypto.randomUUID();
    await storage.users.createIfAbsent({ id, email: `u${n}-${id}@example.test`, workosUserId: 'w' + id });
    return id;
  };
  const owner = await mkUser(1);
  const other = await mkUser(2);
  const newDoc = async (content) => {
    const id = crypto.randomUUID();
    await storage.documents.create({ id, title: 't', ownerId: owner, now: new Date(clock.now()) });
    if (content) {
      await storage.documents.saveContent({ id, expectedVersion: 1, content, savedBy: owner, now: new Date(clock.now()), revisions: [] });
    }
    return id;
  };
  // documents: replace to inject faults; limits: collabLimits overrides.
  const replica = ({ documents, limits } = {}) => {
    const realtime = createMemoryRealtime();
    const collab = createYjsEngine();
    const lines = [];
    const app = createApplication({
      documents: documents || storage.documents, revisions: storage.revisions, users: storage.users, sessions: storage.sessions,
      realtime, collab, collabLimits: limits, now: () => new Date(clock.now()), log: { error: (m, e) => lines.push([m, e && e.message]) }
    });
    return { app, realtime, collab, lines };
  };
  return { clock, storage, owner, other, newDoc, replica };
}

// A client of a replica: syncs, then every local edit is sent with U17.
async function client(r, docId) {
  const synced = await r.app.syncDocument({ docId, stateVector: Y.encodeStateVector(new Y.Doc()) });
  assert.equal(synced.ok, true, 'sync ' + JSON.stringify(synced));
  const doc = new Y.Doc();
  Y.applyUpdate(doc, synced.update);
  const sent = [];
  doc.on('update', (u, origin) => { if (origin !== 'remote') sent.push(u); });
  const text = doc.getText('t');
  return {
    doc, text, synced,
    async type(pos, s, canEdit = true) {
      text.insert(pos, s);
      return r.app.applyUpdate({ docId, update: sent.pop(), canEdit });
    }
  };
}
const textOf = (r, docId) => r.collab.snapshot(docId).content;
const stored = (w, docId) => w.storage.documents.loadCollab(docId);

test('U16: a legacy document rebuilds on first sync (generation 0 -> 1, version unchanged) and its text comes through', async () => {
  const w = await world();
  const docId = await w.newDoc('legacy text');
  const before = await stored(w, docId);
  assert.deepEqual([before.ydoc, before.generation, before.version], [null, 0, 2]);
  const r = w.replica();
  const c = await client(r, docId);
  assert.deepEqual([c.synced.generation, c.synced.frozen, c.text.toString()], [1, null, 'legacy text']);
  const after = await stored(w, docId);
  assert.deepEqual([after.generation, after.version, after.content, after.ydoc !== null], [1, 2, 'legacy text', true]);
  assert.deepEqual(await r.app.syncDocument({ docId: crypto.randomUUID(), stateVector: new Uint8Array([0]) }), { ok: false, reason: 'not_found' });
});

test('U16: at the open-document cap sync answers busy; it answers again once a document is released', async () => {
  const w = await world();
  const [a, b] = [await w.newDoc(), await w.newDoc()];
  const r = w.replica({ limits: { maxOpen: 1 } });
  assert.equal((await r.app.syncDocument({ docId: a, stateVector: new Uint8Array([0]) })).ok, true);
  assert.deepEqual(await r.app.syncDocument({ docId: b, stateVector: new Uint8Array([0]) }), { ok: false, reason: 'busy' });
  await r.app.releaseDocument({ docId: a });
  assert.equal((await r.app.syncDocument({ docId: b, stateVector: new Uint8Array([0]) })).ok, true);
});

test('U17: an editor is relayed; a Viewer is forbidden; a document that is not open is not_found; frozen is frozen', async () => {
  const w = await world();
  const docId = await w.newDoc();
  const r = w.replica({ limits: { maxText: 5 } });
  const c = await client(r, docId);
  assert.equal((await c.type(0, 'abc')).ok, true);
  assert.equal(textOf(r, docId), 'abc');
  const viewer = await (await client(r, docId)).type(3, 'd', false);
  assert.deepEqual(viewer, { ok: false, reason: 'forbidden' });
  assert.equal(textOf(r, docId), 'abc', 'the dropped update is not applied');
  assert.equal((await r.app.applyUpdate({ docId: crypto.randomUUID(), update: new Uint8Array([0, 0]), canEdit: true })).reason, 'not_found');
  await c.type(3, 'defgh'); // reaches the server (text limit of the engine is 102,400; the freeze limit is the use case's 5)
  await r.app.persistDocument({ docId, savedBy: w.owner });
  const frozen = await c.type(8, 'x');
  assert.deepEqual(frozen, { ok: false, reason: 'frozen' });
});

test('U18: a persist writes version + 1, the ydoc, and broadcasts saved with the hash of the stored text', async () => {
  const w = await world();
  const docId = await w.newDoc();
  const r = w.replica();
  const c = await client(r, docId);
  await c.type(0, 'hello');
  const p = await r.app.persistDocument({ docId, savedBy: w.owner });
  assert.deepEqual([p.wrote, p.saved.version, p.saved.generation, p.saved.hash, p.frozen, p.reset], [true, 2, 1, sha('hello'), null, false]);
  assert.deepEqual(r.realtime.broadcasts, [{ docId, event: 'saved', payload: { docId, version: 2, hash: sha('hello') } }]);
  const s = await stored(w, docId);
  assert.deepEqual([s.content, s.version, s.ydoc.length > 0], ['hello', 2, true]);
});

test('U18: nothing local to write (savedBy null) or nothing changed writes nothing and does not bump the version', async () => {
  const w = await world();
  const docId = await w.newDoc();
  const r = w.replica();
  const c = await client(r, docId);
  await c.type(0, 'hello');
  assert.equal((await r.app.persistDocument({ docId, savedBy: null })).wrote, false, 'savedBy null');
  assert.equal((await stored(w, docId)).version, 1);
  assert.equal((await r.app.persistDocument({ docId, savedBy: w.owner })).wrote, true);
  const again = await r.app.persistDocument({ docId, savedBy: w.owner });
  assert.deepEqual([again.wrote, again.retries], [false, 0], 'a savedBy with an unchanged state');
  assert.equal((await stored(w, docId)).version, 2);
  assert.equal(r.realtime.broadcasts.length, 1, 'one saved only');
});

test('U18 race: an update that lands while a persist is reading storage (savedBy null) is persisted by the next tick', async () => {
  const w = await world();
  const docId = await w.newDoc();
  let inject = null;
  const hooked = { ...w.storage.documents, loadCollab: async (id) => {
    const out = await w.storage.documents.loadCollab(id);
    const f = inject;
    inject = null;
    if (f) await f(); // the update arrives between the caller's dirty check and the snapshot
    return out;
  } };
  const r = w.replica({ documents: hooked });
  const c = await client(r, docId);
  inject = () => c.type(0, 'late');
  const first = await r.app.persistDocument({ docId, savedBy: null });
  assert.equal(first.wrote, false, 'the caller had nothing to save');
  assert.equal(textOf(r, docId), 'late', 'the update did land before the snapshot');
  const second = await r.app.persistDocument({ docId, savedBy: w.owner });
  assert.equal(second.wrote, true, 'the next tick persists it');
  assert.equal((await stored(w, docId)).content, 'late');
});

test('U18: two replicas that both edited converge, and the merge returns the diff for the local room', async () => {
  const w = await world();
  const docId = await w.newDoc();
  const [a, b] = [w.replica(), w.replica()];
  const ca = await client(a, docId);
  const cb = await client(b, docId);
  await ca.type(0, 'A');
  assert.equal((await a.app.persistDocument({ docId, savedBy: w.owner })).wrote, true);
  await cb.type(0, 'B');
  const pb = await b.app.persistDocument({ docId, savedBy: w.owner });
  assert.equal(pb.wrote, true);
  assert.equal(pb.diffs.length, 1, 'the peer text arrives as one diff');
  const local = new Y.Doc();
  Y.applyUpdate(local, Y.encodeStateAsUpdate(cb.doc));
  Y.applyUpdate(local, pb.diffs[0]);
  assert.equal(local.getText('t').toString(), textOf(b, docId), 'the diff brings the local clients up to date');
  const pa = await a.app.persistDocument({ docId, savedBy: null });
  assert.equal(pa.wrote, false);
  assert.equal(textOf(a, docId), textOf(b, docId));
  assert.deepEqual([textOf(a, docId).includes('A'), textOf(a, docId).includes('B')], [true, true]);
  assert.equal((await stored(w, docId)).content, textOf(a, docId));
});

test('U18: a lost compare-and-set is retried after merging again, and the retry is counted', async () => {
  const w = await world();
  const docId = await w.newDoc();
  const a = w.replica();
  let lost = 0;
  const flaky = { ...w.storage.documents, saveContent: async (s) => {
    if (lost++ === 0) {
      // a peer persists first: the write below meets a moved version
      await a.app.persistDocument({ docId, savedBy: w.owner });
      return null;
    }
    return w.storage.documents.saveContent(s);
  } };
  const b = w.replica({ documents: flaky });
  const ca = await client(a, docId);
  const cb = await client(b, docId);
  await ca.type(0, 'A');
  await cb.type(0, 'B');
  const pb = await b.app.persistDocument({ docId, savedBy: w.owner });
  assert.deepEqual([pb.wrote, pb.retries], [true, 1]);
  const s = await stored(w, docId);
  assert.deepEqual([s.content.includes('A'), s.content.includes('B')], [true, true], 'nothing lost');
});

test('U18: the retries are bounded: after maxAttempts lost writes it throws instead of looping', async () => {
  const w = await world();
  const docId = await w.newDoc();
  let calls = 0;
  const r = w.replica({ documents: { ...w.storage.documents, saveContent: async () => { calls++; return null; } }, limits: { maxAttempts: 3 } });
  const c = await client(r, docId);
  await c.type(0, 'x');
  await assert.rejects(r.app.persistDocument({ docId, savedBy: w.owner }), /lost the compare-and-set 3 times/);
  assert.equal(calls, 4, 'attempts 0..maxAttempts');
});

test('U18: a merge over the text limit freezes the document once, keeps the last persistable state, and editors get frozen', async () => {
  const w = await world();
  const docId = await w.newDoc();
  const [a, b] = [w.replica({ limits: { maxText: 10 } }), w.replica({ limits: { maxText: 10 } })];
  const ca = await client(a, docId);
  const cb = await client(b, docId);
  await ca.type(0, 'aaaaaaaa');
  await a.app.persistDocument({ docId, savedBy: w.owner });
  await cb.type(0, 'bbbbbbbb');
  const first = await b.app.persistDocument({ docId, savedBy: w.owner });
  assert.deepEqual([first.wrote, first.frozen, first.newlyFrozen], [false, 'text', true]);
  const second = await b.app.persistDocument({ docId, savedBy: w.owner });
  assert.deepEqual([second.frozen, second.newlyFrozen], ['text', false]);
  const s = await stored(w, docId);
  assert.deepEqual([s.content, s.version], ['aaaaaaaa', 2], 'the last persistable state stays');
  assert.deepEqual(await cb.type(0, 'c'), { ok: false, reason: 'frozen' });
  assert.equal((await b.app.syncDocument({ docId, stateVector: new Uint8Array([0]) })).frozen, 'text');
});

test('U18: the revision rules with the last editor: the checkpoint holds the replaced text and its saver', async () => {
  const w = await world();
  const docId = await w.newDoc();
  const r = w.replica();
  const c = await client(r, docId);
  await c.type(0, 'one');
  await r.app.persistDocument({ docId, savedBy: w.owner });
  assert.deepEqual(await w.storage.revisions.list(docId), [], 'version 1 -> 2 never writes a revision');
  w.clock.advance(2 * MIN);
  await c.type(3, '+two');
  await r.app.persistDocument({ docId, savedBy: w.other });
  const revs = await w.storage.revisions.list(docId);
  assert.deepEqual(revs.map((x) => [x.number, x.kind, x.savedBy, x.docVersion]), [[1, 'checkpoint', w.owner, 2]]);
  assert.equal((await w.storage.revisions.get(docId, 1)).content, 'one');
});

test('U18: a generation change by the other replica (compaction) makes the persist reset and the document reopen from storage', async () => {
  const w = await world();
  const docId = await w.newDoc();
  const a = w.replica();
  const b = w.replica({ limits: { compactBytes: 1 } });
  const ca = await client(a, docId);
  await ca.type(0, 'hello');
  await a.app.persistDocument({ docId, savedBy: w.owner });
  await b.app.syncDocument({ docId, stateVector: new Uint8Array([0]) });
  b.realtime.setMemberCount(0);
  assert.equal((await b.app.releaseDocument({ docId })).compacted, true);
  const p = await a.app.persistDocument({ docId, savedBy: null });
  assert.deepEqual([p.reset, p.generation, p.wrote], [true, 2, false]);
  const again = await a.app.syncDocument({ docId, stateVector: new Uint8Array([0]) });
  assert.equal(again.generation, 2);
  assert.equal(textOf(a, docId), 'hello', 'reopened from storage');
});

test('U4: a PUT after live unpersisted typing flushes it into the checkpoint, replaces the text in ONE write and relays it', async () => {
  const w = await world();
  const docId = await w.newDoc();
  const r = w.replica();
  const c = await client(r, docId);
  await c.type(0, 'base');
  await r.app.persistDocument({ docId, savedBy: w.owner });
  await c.type(4, '+live'); // typed, not persisted
  w.clock.advance(11 * MIN);
  const saved = await r.app.saveDocument({ userId: w.owner, docId, content: 'new', version: 2 });
  assert.deepEqual([saved.content, saved.version], ['new', 3]);
  const revs = await w.storage.revisions.list(docId);
  assert.deepEqual(revs.map((x) => x.kind), ['checkpoint']);
  assert.equal((await w.storage.revisions.get(docId, 1)).content, 'base+live', 'the live text reaches history');
  assert.equal(r.realtime.updates.filter((u) => u.docId === docId && u.event === 'update').length, 1, 'every editor receives the replace');
  const s = await stored(w, docId);
  const check = createYjsEngine();
  assert.equal(check.open('x', { ydoc: s.ydoc, content: 'new', generation: s.generation }).status, 'ready', 'the stored ydoc equals the new text');
  assert.equal(r.collab.openCount(), 0, 'nobody watches it here, so it leaves memory');
});

test('U13: a restore after live typing records the live text as before_restore; both are one write', async () => {
  const w = await world();
  const docId = await w.newDoc();
  const r = w.replica();
  const c = await client(r, docId);
  await c.type(0, 'one');
  await r.app.persistDocument({ docId, savedBy: w.owner });
  w.clock.advance(11 * MIN);
  await c.type(3, '+two');
  await r.app.persistDocument({ docId, savedBy: w.owner }); // version 3, checkpoint 1 holds 'one'
  await c.type(7, '+live');
  const restored = await r.app.restoreRevision({ userId: w.owner, docId, number: 1, version: 3 });
  assert.deepEqual([restored.content, restored.version], ['one', 4]);
  const revs = await w.storage.revisions.list(docId);
  assert.deepEqual(revs.map((x) => x.kind).sort(), ['before_restore', 'checkpoint', 'restore']);
  const before = revs.find((x) => x.kind === 'before_restore');
  assert.equal((await w.storage.revisions.get(docId, before.number)).content, 'one+two+live');
  assert.equal((await stored(w, docId)).content, 'one');
  assert.equal(r.realtime.updates.length, 1);
});

test('U4 and U13: a stale version is still a conflict and changes nothing live', async () => {
  const w = await world();
  const docId = await w.newDoc();
  const r = w.replica();
  const c = await client(r, docId);
  await c.type(0, 'abc');
  await r.app.persistDocument({ docId, savedBy: w.owner });
  await rejectsWith(r.app.saveDocument({ userId: w.owner, docId, content: 'x', version: 1 }), 'ApplicationError', 'conflict', { currentVersion: 2, shared: false });
  await rejectsWith(r.app.restoreRevision({ userId: w.owner, docId, number: 1, version: 1 }), 'ApplicationError', 'revision_not_found');
  assert.equal(textOf(r, docId), 'abc');
  assert.deepEqual(r.realtime.updates, []);
});

test('U4: a lost write closes the open document (its memory no longer matches storage)', async () => {
  const w = await world();
  const docId = await w.newDoc();
  const r = w.replica({ documents: { ...w.storage.documents, saveContent: async () => null } });
  const c = await client(r, docId);
  await c.type(0, 'abc');
  await rejectsWith(r.app.saveDocument({ userId: w.owner, docId, content: 'x', version: 1 }), 'ApplicationError', 'conflict');
  assert.equal(r.collab.openCount(), 0);
  assert.equal((await r.app.applyUpdate({ docId, update: new Uint8Array([0, 0]), canEdit: true })).reason, 'not_found');
  assert.deepEqual(r.realtime.updates, [], 'nothing was relayed for the lost write');
});

test('U5: deleting a document closes it in the engine, and a sync then finds nothing', async () => {
  const w = await world();
  const docId = await w.newDoc();
  const r = w.replica();
  await client(r, docId);
  assert.equal(r.collab.openCount(), 1);
  await r.app.deleteDocument({ userId: w.owner, docId });
  assert.equal(r.collab.openCount(), 0);
  assert.deepEqual(await r.app.syncDocument({ docId, stateVector: new Uint8Array([0]) }), { ok: false, reason: 'not_found' });
});

test('U19: a small document just closes; an unknown one is not released', async () => {
  const w = await world();
  const docId = await w.newDoc('tiny');
  const r = w.replica();
  await client(r, docId);
  assert.deepEqual(await r.app.releaseDocument({ docId }), { released: true, compacted: false, reason: 'small' });
  assert.equal(r.collab.openCount(), 0);
  assert.deepEqual(await r.app.releaseDocument({ docId }), { released: false, compacted: false });
});

test('U19: a big document is compacted only when nobody is connected on any replica; unknown or busy skips; the document closes anyway', async () => {
  const w = await world();
  const run = async (members) => {
    const docId = await w.newDoc();
    const r = w.replica({ limits: { compactBytes: 1 } });
    const c = await client(r, docId);
    await c.type(0, 'hello');
    await r.app.persistDocument({ docId, savedBy: w.owner });
    r.realtime.setMemberCount(members);
    const out = await r.app.releaseDocument({ docId });
    assert.equal(r.collab.openCount(), 0, 'closed in every case');
    return { out, docId, s: await stored(w, docId) };
  };
  const zero = await run(0);
  assert.equal(zero.out.compacted, true);
  assert.deepEqual([zero.s.generation, zero.s.version, zero.s.content], [2, 2, 'hello'], 'generation + 1, version and text unchanged');
  assert.deepEqual(Buffer.from(zero.s.ydoc), Buffer.from(createYjsEngine().seed('hello', 2)), 'the seed of the new generation');
  const busy = await run(2);
  assert.deepEqual([busy.out.compacted, busy.out.reason, busy.s.generation], [false, 'busy', 1]);
  const unknown = await run(null);
  assert.deepEqual([unknown.out.compacted, unknown.out.reason, unknown.s.generation], [false, 'unknown_members', 1]);
});

test('U19: a persist that raced the compaction wins (conflict, no data change)', async () => {
  const w = await world();
  const docId = await w.newDoc();
  const a = w.replica({ limits: { compactBytes: 1 } });
  const b = w.replica();
  const ca = await client(a, docId);
  const cb = await client(b, docId);
  await ca.type(0, 'A');
  await a.app.persistDocument({ docId, savedBy: w.owner });
  await cb.type(0, 'B');
  await b.app.persistDocument({ docId, savedBy: w.owner }); // moves the stored version past what a knows
  a.realtime.setMemberCount(0);
  const out = await a.app.releaseDocument({ docId });
  assert.deepEqual([out.compacted, out.reason], [false, 'conflict']);
  const s = await stored(w, docId);
  assert.deepEqual([s.generation, s.content.includes('B')], [1, true]);
});

test('U16: open rebuilds from content when the projection differs (content-only write, or a ydoc of another text)', async () => {
  const w = await world();
  const docId = await w.newDoc();
  const a = w.replica();
  const ca = await client(a, docId);
  await ca.type(0, 'hello');
  await a.app.persistDocument({ docId, savedBy: w.owner }); // version 2, generation 1
  // old code writes content only: the ydoc is cleared
  await w.storage.documents.saveContent({ id: docId, expectedVersion: 2, content: 'old-code', savedBy: w.owner, now: new Date(w.clock.now()), revisions: [] });
  const c = await client(w.replica(), docId);
  assert.deepEqual([c.text.toString(), c.synced.generation], ['old-code', 2]);
  // a ydoc that holds another text than `content`
  const s = await stored(w, docId);
  await w.storage.documents.saveContent({ id: docId, expectedVersion: s.version, content: 'different', savedBy: w.owner, now: new Date(w.clock.now()), revisions: [], ydoc: createYjsEngine().seed('hello', 0), expectedGeneration: s.generation });
  const d = await client(w.replica(), docId);
  assert.deepEqual([d.text.toString(), d.synced.generation], ['different', 3]);
});

test('U16: two replicas opening a legacy document at once end with its text once and one generation step', async () => {
  const w = await world();
  const docId = await w.newDoc('legacy');
  const [a, b] = [w.replica(), w.replica()];
  const stateVector = Y.encodeStateVector(new Y.Doc());
  const [ra, rb] = await Promise.all([a.app.syncDocument({ docId, stateVector }), b.app.syncDocument({ docId, stateVector })]);
  assert.deepEqual([ra.ok, rb.ok, ra.generation, rb.generation], [true, true, 1, 1]);
  assert.deepEqual([textOf(a, docId), textOf(b, docId)], ['legacy', 'legacy']);
  const both = new Y.Doc();
  Y.applyUpdate(both, ra.update);
  Y.applyUpdate(both, rb.update);
  assert.equal(both.getText('t').toString(), 'legacy', 'one lineage: the two answers merge to the text once');
  assert.equal((await stored(w, docId)).generation, 1);
});

test('U16: a storage failure during open passes through and leaves nothing half-open', async () => {
  const w = await world();
  const docId = await w.newDoc('text');
  const r = w.replica();
  w.storage.failNext(1);
  await assert.rejects(r.app.syncDocument({ docId, stateVector: new Uint8Array([0]) }), (err) => err.name === 'StorageUnavailableError');
  assert.equal(r.collab.openCount(), 0);
  const failing = w.replica({ documents: { ...w.storage.documents, compact: async () => { throw new Error('compact failed'); } } });
  await assert.rejects(failing.app.syncDocument({ docId, stateVector: new Uint8Array([0]) }), /compact failed/);
  assert.equal(failing.collab.openCount(), 0);
  assert.equal((await r.app.syncDocument({ docId, stateVector: new Uint8Array([0]) })).ok, true, 'the next try works');
});
