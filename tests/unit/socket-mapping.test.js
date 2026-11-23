// P5-D3 socket mapping (5d): every outcome of the join handler, which calls U14 and maps what it throws to
// the ack; and the sweep order (P5-D5 amendment D1a, P5-D1 amendment D2a): the session sweep first, then
// U15 only when the session lookup succeeded. Through the real handlers on the in-memory test app.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { startApp, sha256 } = require('../fakes/test-app');

const json = (cookie) => ({ cookie, 'Content-Type': 'application/json' });

async function setup() {
  const app = await startApp();
  const owner = await app.login();
  const viewer = await app.login();
  const stranger = await app.login();
  const doc = (await app.call('POST', '/api/docs', { headers: json(owner.cookie), body: JSON.stringify({ title: 'd' }) })).json;
  const viewerEmail = (await app.storage.users.findById(viewer.userId)).email;
  await app.call('PUT', `/api/docs/${doc.id}/access`, { headers: json(owner.cookie), body: JSON.stringify({ email: viewerEmail, level: 'viewer' }) });
  const join = (user, docId = doc.id) => app.realtimeHandlers.onJoin({ tokenHash: user ? sha256(user.token) : crypto.randomBytes(32).toString('hex') }, { docId });
  return { app, owner, viewer, stranger, doc, join };
}

test('join success: { ok: true, canEdit } with the edit right of the level (the gateway acks exactly { ok: true })', async () => {
  const { app, owner, viewer, join } = await setup();
  try {
    assert.deepEqual([await join(owner), await join(viewer)], [{ ok: true, canEdit: true }, { ok: true, canEdit: false }]);
  } finally {
    await app.close();
  }
});

test('join not_found: bad id, no live session, no document, not a member; nothing logged or counted', async () => {
  const { app, owner, stranger, join } = await setup();
  try {
    const nf = { error: 'not_found' };
    assert.deepEqual(await join(owner, 'not-a-uuid'), nf);
    assert.deepEqual(await join(null), nf);
    assert.deepEqual(await join(owner, crypto.randomUUID()), nf);
    assert.deepEqual(await join(stranger), nf);
    assert.deepEqual(app.metrics.errorKinds(), []);
  } finally {
    await app.close();
  }
});

test('join on a stored row that breaks an invariant: not_found, logged kind="invariant"; storage down: unavailable, kind="storage"', async () => {
  const { app, owner, doc, join } = await setup();
  try {
    const realLoad = app.storage.documents.load;
    app.storage.documents.load = async (id) => ({ ...(await realLoad(id)), title: ' padded' });
    assert.deepEqual(await join(owner), { error: 'not_found' });
    assert.ok(app.lines.some((l) => l.msg === 'stored document breaks an invariant: ' + doc.id));
    app.storage.documents.load = async () => { throw new Error('db down'); };
    assert.deepEqual(await join(owner), { error: 'unavailable' });
    assert.deepEqual(app.metrics.errorKinds(), ['invariant', 'storage']);
    app.storage.documents.load = realLoad;
  } finally {
    await app.close();
  }
});

test('sweep order: a failed session lookup skips the access check (no level lookup, nobody disconnected)', async () => {
  const { app } = await setup();
  try {
    let levelLookups = 0;
    const gateway = {
      localConnections: () => [{ id: 'c1', tokenHash: 'h1', userId: crypto.randomUUID(), docs: [{ docId: crypto.randomUUID(), canEdit: true }] }],
      disconnectLocal: () => assert.fail('nobody may be disconnected')
    };
    app.storage.sessions.liveTokenHashes = async () => { throw new Error('db down'); };
    app.storage.documents.levelsFor = async () => { levelLookups++; return []; };
    await app.realtimeHandlers.sweep(gateway);
    assert.equal(levelLookups, 0);
    assert.ok(app.lines.some((l) => l.msg === 'session sweep skipped'));
  } finally {
    await app.close();
  }
});

test('sweep order: after a successful session lookup, U15 gets only the live connections (5d review 6)', async () => {
  const { app, owner, viewer, doc } = await setup();
  try {
    const asked = [];
    const disconnected = [];
    const liveHash = sha256(owner.token);
    const gateway = {
      localConnections: () => [
        { id: 'live', tokenHash: liveHash, userId: owner.userId, docs: [{ docId: doc.id, canEdit: true }] },
        { id: 'dead', tokenHash: 'f'.repeat(64), userId: viewer.userId, docs: [{ docId: doc.id, canEdit: false }] }
      ],
      disconnectLocal: (ids) => disconnected.push(...ids)
    };
    const real = app.storage.documents.levelsFor;
    app.storage.documents.levelsFor = async (pairs) => { asked.push(...pairs.map((p) => p.userId)); return real(pairs); };
    await app.realtimeHandlers.sweep(gateway);
    assert.deepEqual(disconnected, ['dead'], 'the dead session is disconnected by the session sweep');
    assert.deepEqual(asked, [owner.userId], 'U15 asked only for the live connection');
  } finally {
    await app.close();
  }
});

test('join: a storage layer that throws a non-Error (null) still answers unavailable, as in Phase 4 (5d review 4)', async () => {
  const { app, owner, join } = await setup();
  try {
    app.storage.documents.load = async () => { throw null; }; // eslint-disable-line no-throw-literal
    assert.deepEqual(await join(owner), { error: 'unavailable' });
  } finally {
    await app.close();
  }
});
