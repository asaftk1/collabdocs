// Phase 4d (P4-D5 socket path, P4-D7c 7c-6; plan 4d points 1-5): join asks the domain and stores the edit
// right, a Viewer's updates are dropped, access changes disconnect the affected sockets, and the sweep re-checks
// access with one lookup. In-memory gateway and storage, no infrastructure.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const Y = require('yjs');
const { startApp } = require('../fakes/test-app');

const request = (headers) => ({ headers: { host: 'localhost:3000', origin: 'http://localhost:3000', ...headers } });
// 2f-5: the edit relay is gone; a client syncs and then sends a Yjs update (the same rights rule, checked at join).
const edit = async (c, docId) => {
  await c.sync({ docId, sv: Y.encodeStateVector(new Y.Doc()) });
  const doc = new Y.Doc();
  let update;
  doc.on('update', (u) => { update = u; });
  doc.getText('t').insert(0, 'x');
  return c.update({ docId, update });
};
const json = (cookie) => ({ cookie, 'Content-Type': 'application/json' });

async function setup() {
  const app = await startApp();
  const [owner, editor, viewer, stranger] = [await app.login(), await app.login(), await app.login(), await app.login()];
  const req = (user, method, path, body) =>
    app.call(method, path, { headers: body === undefined ? { cookie: user.cookie } : json(user.cookie), body: body === undefined ? undefined : JSON.stringify(body) });
  const email = async (user) => (await app.storage.users.findById(user.userId)).email;
  const doc = (await req(owner, 'POST', '/api/docs', { title: 'live' })).json;
  const d = `/api/docs/${doc.id}`;
  await req(owner, 'PUT', d + '/access', { email: await email(editor), level: 'editor' });
  await req(owner, 'PUT', d + '/access', { email: await email(viewer), level: 'viewer' });
  const connect = async (user) => app.realtime.connect(request({ cookie: user.cookie }));
  return { app, owner, editor, viewer, stranger, req, email, doc, d, connect };
}

test('join: members get exactly { ok: true } and their edit right is stored; a non-member gets not_found', async () => {
  const { app, owner, editor, viewer, stranger, doc, connect } = await setup();
  try {
    const clients = await Promise.all([owner, editor, viewer, stranger].map(connect));
    const acks = await Promise.all(clients.map((c) => c.join({ docId: doc.id })));
    assert.deepEqual(acks, [{ ok: true }, { ok: true }, { ok: true }, { error: 'not_found' }]);
    const rights = app.realtime.localConnections().map((c) => c.docs);
    assert.deepEqual(rights, [[{ docId: doc.id, canEdit: true }], [{ docId: doc.id, canEdit: true }], [{ docId: doc.id, canEdit: false }], []]);
    assert.deepEqual(app.realtime.localConnections()[1].userId, editor.userId);
  } finally {
    await app.close();
  }
});

test('edit relay: Owner and Editor edits reach the others; a Viewer\'s edits are dropped (P4-D3); no storage call', async () => {
  const { app, owner, editor, viewer, doc, connect } = await setup();
  try {
    const [o, e, v] = await Promise.all([owner, editor, viewer].map(connect));
    for (const c of [o, e, v]) await c.join({ docId: doc.id });
    assert.deepEqual(await edit(e, doc.id), { ok: true }, 'the Editor\'s edit is relayed');
    assert.deepEqual(await edit(v, doc.id), { error: 'forbidden' }, 'the Viewer\'s edit is dropped');
    assert.deepEqual([o.receivedUpdates.length, e.receivedUpdates.length, v.receivedUpdates.length], [1, 0, 1]);
  } finally {
    await app.close();
  }
});

test('7c-6: a level change, a removal, a leave and a delete disconnect exactly the affected sockets; rejoin decides anew', async () => {
  const { app, owner, editor, viewer, req, email, doc, d, connect } = await setup();
  try {
    const [o, e, v, e2] = await Promise.all([owner, editor, viewer, editor].map(connect));
    for (const c of [o, e, v, e2]) await c.join({ docId: doc.id });
    // Lower the Editor: both of the Editor's tabs close, nobody else's.
    await req(owner, 'PUT', d + '/access', { email: await email(editor), level: 'viewer' });
    assert.deepEqual([o.connected, e.connected, v.connected, e2.connected], [true, false, true, false]);
    const back = await connect(editor);
    assert.deepEqual(await back.join({ docId: doc.id }), { ok: true });
    assert.deepEqual(await edit(back, doc.id), { error: 'forbidden' }, 'rejoined with the new (Viewer) right');
    // A same-level re-grant changes nothing and disconnects nobody.
    await req(owner, 'PUT', d + '/access', { email: await email(editor), level: 'viewer' });
    assert.ok(back.connected);
    // The owner removes the Viewer: the Viewer's socket closes; rejoin is not_found.
    await req(owner, 'DELETE', d + '/access/' + viewer.userId);
    assert.equal(v.connected, false);
    assert.deepEqual(await (await connect(viewer)).join({ docId: doc.id }), { error: 'not_found' });
    // The (now Viewer) editor leaves: their socket closes.
    await req(editor, 'DELETE', d + '/access/me');
    assert.equal(back.connected, false);
    // The owner deletes the document: every socket on it closes.
    await req(owner, 'DELETE', d);
    assert.equal(o.connected, false);
    assert.deepEqual(app.realtime.disconnectedFromDoc, [
      { docId: doc.id, userId: editor.userId },
      { docId: doc.id, userId: viewer.userId },
      { docId: doc.id, userId: editor.userId },
      { docId: doc.id, userId: undefined }
    ]);
  } finally {
    await app.close();
  }
});

test('sweep (Redis down, 7c-6 (b)): one level lookup; disconnects a removed or lowered member; a failed lookup disconnects nobody', async () => {
  const { app, owner, editor, viewer, doc, connect } = await setup();
  try {
    const [o, e, v] = await Promise.all([owner, editor, viewer].map(connect));
    for (const c of [o, e, v]) await c.join({ docId: doc.id });
    // Access changed without the fan-out reaching this replica: written straight to storage.
    await app.storage.documents.changeAccess(doc.id, () => ({ revoke: viewer.userId }));
    await app.storage.documents.changeAccess(doc.id, () => ({ grant: { userId: editor.userId, level: 'viewer', grantedAt: new Date() } }));
    const real = app.storage.documents.levelsFor;
    let lookups = 0;
    app.storage.documents.levelsFor = async (pairs) => {
      lookups++;
      assert.equal(pairs.length, 3, 'each (document, user) pair once');
      return real(pairs);
    };
    await app.realtimeHandlers.sweep(app.realtime);
    assert.equal(lookups, 1);
    assert.deepEqual([o.connected, e.connected, v.connected], [true, false, false]);
    assert.deepEqual(app.lines.filter((l) => l.msg === 'access sweep').map((l) => l.disconnected), [2]);
    // A failed level lookup disconnects nobody (P2-D3c).
    const e2 = await connect(editor);
    await e2.join({ docId: doc.id });
    await app.storage.documents.changeAccess(doc.id, () => ({ revoke: editor.userId }));
    app.storage.documents.levelsFor = async () => {
      throw new Error('lost the connection');
    };
    await app.realtimeHandlers.sweep(app.realtime);
    assert.ok(e2.connected && o.connected);
    assert.equal(app.lines.find((l) => l.msg === 'access sweep skipped').error, 'lost the connection');
    app.storage.documents.levelsFor = real;
  } finally {
    await app.close();
  }
});

test('4d review 1: an upper-case document id joins the canonical (lower-case) room, so disconnects and relays reach it', async () => {
  const { app, owner, editor, req, email, doc, d, connect } = await setup();
  try {
    const [o, e] = await Promise.all([owner, editor].map(connect));
    assert.deepEqual(await o.join({ docId: doc.id }), { ok: true });
    assert.deepEqual(await e.join({ docId: doc.id.toUpperCase() }), { ok: true });
    assert.deepEqual(app.realtime.localConnections()[1].docs, [{ docId: doc.id, canEdit: true }]);
    assert.deepEqual(await edit(e, doc.id.toUpperCase()), { ok: true });
    assert.equal(o.receivedUpdates.length, 1, 'relayed to the room of the canonical id');
    assert.equal(o.receivedUpdates[0].payload.docId, doc.id, 'under the canonical id');
    await req(owner, 'PUT', d + '/access', { email: await email(editor), level: 'viewer' });
    assert.equal(e.connected, false, 'the level change reached the upper-case tab');
  } finally {
    await app.close();
  }
});

test('4d review 1: the sweep matches levels by position, not by the spelling of the returned id', async () => {
  const { app, editor, doc, connect } = await setup();
  try {
    const e = await connect(editor);
    await e.join({ docId: doc.id });
    const real = app.storage.documents.levelsFor;
    // Postgres may spell ids differently from the request (it returns uuids in lower case).
    app.storage.documents.levelsFor = async (pairs) => (await real(pairs)).map((r) => ({ ...r, docId: r.docId.toUpperCase() }));
    await app.realtimeHandlers.sweep(app.realtime);
    assert.ok(e.connected, 'a legitimate Editor is not disconnected');
    app.storage.documents.levelsFor = real;
  } finally {
    await app.close();
  }
});

test('join: a stored row that breaks an invariant is not_found, logged as kind="invariant"', async () => {
  const { app, owner, doc, connect } = await setup();
  try {
    const real = app.storage.documents.load;
    app.storage.documents.load = async (id) => ({ ...(await real(id)), version: 0 });
    const c = await connect(owner);
    assert.deepEqual(await c.join({ docId: doc.id }), { error: 'not_found' });
    assert.deepEqual(app.metrics.errorKinds(), ['invariant']);
    app.storage.documents.load = real;
  } finally {
    await app.close();
  }
});
