// T-U2 (2f-4, P2-F1 c): the Yjs sync and update handlers (src/web/realtime/handlers.js) on the in-memory gateway and
// storage. Real Y.Doc objects play the clients. The rights, the limits and the answers; the rules themselves are T-U3/T-U4.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const Y = require('yjs');
const { startApp } = require('../fakes/test-app');
const { createApplication } = require('../../src/application');
const { createYjsEngine } = require('../../src/infrastructure/adapters/yjs');
const { createRealtimeHandlers } = require('../../src/web/realtime/handlers');

const origin = 'http://localhost:3000';
const request = (cookie) => ({ headers: { host: 'localhost:3000', origin, cookie } });
const emptySv = () => Y.encodeStateVector(new Y.Doc());

async function setup({ limits, collabConfig } = {}) {
  const app = await startApp();
  const alice = await app.login();
  const bob = await app.login();
  const collab = createYjsEngine();
  const calls = [];
  const metrics = new Proxy({}, { get: (_, name) => (...args) => calls.push([name, ...args]) });
  const application = createApplication({
    documents: app.storage.documents, revisions: app.storage.revisions, users: app.storage.users, sessions: app.storage.sessions,
    realtime: app.realtime, collab, collabLimits: limits, now: () => new Date(), log: { error() {} }
  });
  const handlers = createRealtimeHandlers({ sessions: app.storage.sessions, application, log: { error() {} }, realtime: app.realtime, metrics, collabConfig: { membersTtlMs: -1, manual: true, ...collabConfig } });
  app.realtime.attach(null, handlers);
  const newDoc = async (user) => {
    const id = crypto.randomUUID();
    await app.storage.documents.create({ id, title: 't', ownerId: user.userId, now: new Date() });
    return id;
  };
  const connect = (user) => app.realtime.connect(request(user.cookie));
  const joined = async (user, docId) => {
    const c = await connect(user);
    assert.deepEqual(await c.join({ docId }), { ok: true });
    return c;
  };
  // a client with its own Y.Doc that has synced with the server
  const editor = async (c, docId) => {
    const r = await c.sync({ docId, sv: emptySv() });
    const doc = new Y.Doc();
    if (r.ok) Y.applyUpdate(doc, r.update);
    const sent = [];
    doc.on('update', (u, o) => { if (o !== 'remote') sent.push(u); });
    return { doc, text: doc.getText('t'), r, send: (pos, s) => { doc.getText('t').insert(pos, s); return c.update({ docId, update: sent.pop() }); } };
  };
  return { app, alice, bob, collab, calls, handlers, newDoc, connect, joined, editor, close: () => app.close() };
}

test('sync: only from a joined connection; the answer carries update, stateVector, generation and frozen', async () => {
  const s = await setup();
  try {
    const docId = await s.newDoc(s.alice);
    const c = await s.connect(s.alice);
    assert.deepEqual(await c.sync({ docId, sv: emptySv() }), { error: 'not_found' }, 'not joined');
    await c.join({ docId });
    const r = await c.sync({ docId, sv: emptySv() });
    assert.equal(r.ok, true);
    assert.deepEqual([r.generation, r.frozen, r.update instanceof Uint8Array, r.stateVector instanceof Uint8Array], [1, null, true, true]);
    assert.deepEqual(await c.sync({ docId, sv: 'not bytes' }), { error: 'not_found' });
    assert.deepEqual(await c.sync({ docId: 'nope', sv: emptySv() }), { error: 'not_found' });
    assert.equal(s.handlers.collab.isTracked(docId), true, 'a synced document joins the persist loop');
  } finally {
    await s.close();
  }
});

test('update: from a joined editor it is relayed to the others and acked; the sender gets no copy', async () => {
  const s = await setup();
  try {
    const docId = await s.newDoc(s.alice);
    const [a, b] = [await s.joined(s.alice, docId), await s.joined(s.alice, docId)];
    const ea = await s.editor(a, docId);
    await s.editor(b, docId);
    assert.deepEqual(await ea.send(0, 'hi'), { ok: true });
    assert.equal(s.collab.snapshot(docId).content, 'hi');
    assert.equal(b.receivedUpdates.length, 1);
    assert.deepEqual([b.receivedUpdates[0].event, b.receivedUpdates[0].payload.docId], ['update', docId]);
    assert.deepEqual(a.receivedUpdates, []);
    assert.ok(s.calls.some((c) => c[0] === 'collabUpdate' && c[1] === 'ok'));
  } finally {
    await s.close();
  }
});

test('update: a Viewer is refused forbidden and not relayed; a connection that did not join gets not_found', async () => {
  const s = await setup();
  try {
    const docId = await s.newDoc(s.alice);
    await s.app.storage.documents.changeAccess(docId, () => ({ grant: { userId: s.bob.userId, level: 'viewer', grantedAt: new Date() } }));
    const owner = await s.joined(s.alice, docId);
    await s.editor(owner, docId);
    const viewer = await s.joined(s.bob, docId);
    const ev = await s.editor(viewer, docId);
    assert.deepEqual(await ev.send(0, 'x'), { error: 'forbidden' });
    assert.deepEqual(owner.receivedUpdates, []);
    assert.equal(s.collab.snapshot(docId).content, '');
    const stranger = await s.connect(s.bob);
    assert.deepEqual(await stranger.update({ docId, update: new Uint8Array([0, 0]) }), { error: 'not_found' });
    assert.ok(s.calls.some((c) => c[0] === 'collabUpdate' && c[1] === 'forbidden'));
  } finally {
    await s.close();
  }
});

test('update: an oversize update is too_large and the text is unchanged; malformed bytes never throw', async () => {
  const s = await setup();
  try {
    const docId = await s.newDoc(s.alice);
    const c = await s.joined(s.alice, docId);
    const e = await s.editor(c, docId);
    await e.send(0, 'keep');
    const big = new Y.Doc();
    let upd;
    big.on('update', (u) => { upd = u; });
    big.getText('t').insert(0, 'z'.repeat(262144));
    assert.deepEqual(await c.update({ docId, update: upd }), { error: 'too_large' });
    assert.deepEqual(await c.update({ docId, update: new Uint8Array([1, 2, 3]) }), { error: 'malformed' });
    assert.deepEqual(await c.update({ docId, update: 'text' }), { error: 'not_found' }, 'not bytes at all');
    assert.deepEqual(await c.update(null), { error: 'not_found' });
    assert.equal(s.collab.snapshot(docId).content, 'keep');
  } finally {
    await s.close();
  }
});

test('update: at the dirty-bytes cap new updates get busy (and the rejection is counted); a persist makes room', async () => {
  const s = await setup({ collabConfig: { dirtyBytesCap: 20 } });
  try {
    const docId = await s.newDoc(s.alice);
    const c = await s.joined(s.alice, docId);
    const e = await s.editor(c, docId);
    assert.deepEqual(await e.send(0, 'a'.repeat(30)), { ok: true });
    assert.ok(s.handlers.collab.dirtyBytes() >= 20);
    assert.deepEqual(await e.send(0, 'b'), { error: 'busy' });
    assert.ok(s.calls.some((c2) => c2[0] === 'collabRejected' && c2[1] === 'cap'));
    await s.handlers.collab.tick(docId);
    assert.equal(s.handlers.collab.dirtyBytes(), 0);
    assert.deepEqual(await e.send(0, 'c'), { ok: true });
  } finally {
    await s.close();
  }
});

test('sync at the open-document cap releases the least recently used clean document nobody watches, else answers busy', async () => {
  const s = await setup({ limits: { maxOpen: 1 } });
  try {
    const [d1, d2] = [await s.newDoc(s.alice), await s.newDoc(s.alice)];
    const first = await s.joined(s.alice, d1);
    await s.editor(first, d1);
    const second = await s.joined(s.alice, d2);
    assert.deepEqual(await second.sync({ docId: d2, sv: emptySv() }), { error: 'busy' }, 'd1 is watched by a connection: nothing to release');
    assert.ok(s.calls.some((c) => c[0] === 'collabRejected' && c[1] === 'busy'));
    s.app.realtime.disconnectLocal([first.id]);
    const r = await second.sync({ docId: d2, sv: emptySv() });
    assert.equal(r.ok, true, 'd1 was released to make room');
    assert.deepEqual([s.handlers.collab.isTracked(d1), s.handlers.collab.isTracked(d2), s.collab.openCount()], [false, true, 1]);
  } finally {
    await s.close();
  }
});

test('an update that arrives while its document is being released gets not_found (the client syncs again and loses nothing)', async () => {
  const s = await setup();
  try {
    const docId = await s.newDoc(s.alice);
    const c = await s.joined(s.alice, docId);
    const e = await s.editor(c, docId);
    const release = s.handlers.collab.release(docId); // the tracked document is clean: release starts and awaits releaseDocument
    assert.equal(s.handlers.collab.isReleasing(docId), true);
    assert.deepEqual(await e.send(0, 'late'), { error: 'not_found' });
    await release;
    assert.equal(s.handlers.collab.isTracked(docId), false);
  } finally {
    await s.close();
  }
});
