// Phase 4c (P4-D4, P4-D7c 7c-2 to 7c-4, 7c-9; plan 8.3): the new routes and the domain error mapping on the
// in-memory storage with the fake clock, through the real pipeline (no infrastructure).
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { startApp, sha256 } = require('../fakes/test-app');

const MIN = 60 * 1000;
const json = (cookie) => ({ cookie, 'Content-Type': 'application/json' });

async function setup() {
  const app = await startApp();
  const owner = await app.login();
  const editor = await app.login();
  const req = (user, method, path, body) =>
    app.call(method, path, { headers: body === undefined ? { cookie: user.cookie } : json(user.cookie), body: body === undefined ? undefined : JSON.stringify(body) });
  const doc = (await req(owner, 'POST', '/api/docs', { title: 'doc' })).json;
  const editorEmail = (await app.storage.users.findById(editor.userId)).email;
  assert.equal((await req(owner, 'PUT', `/api/docs/${doc.id}/access`, { email: editorEmail, level: 'editor' })).status, 200);
  return { app, owner, editor, req, doc, d: `/api/docs/${doc.id}` };
}

test('AC5 with the fake clock: the 10-minute checkpoint holds the replaced text; restore records before_restore and broadcasts restored: true', async () => {
  const { app, owner, editor, req, d, doc } = await setup();
  try {
    assert.equal((await req(owner, 'PUT', d, { content: 'v2', version: 1 })).status, 200);
    app.clock.advance(9 * MIN);
    assert.equal((await req(owner, 'PUT', d, { content: 'v3', version: 2 })).status, 200);
    assert.deepEqual((await req(owner, 'GET', d + '/revisions')).json, [], 'same saver under 10 minutes: nothing');
    app.clock.advance(1 * MIN);
    assert.equal((await req(owner, 'PUT', d, { content: 'v4', version: 3 })).status, 200);
    const [rev] = (await req(editor, 'GET', d + '/revisions')).json;
    assert.deepEqual([rev.number, rev.kind, rev.docVersion, rev.byMe], [1, 'checkpoint', 3, false]);
    assert.equal((await req(editor, 'GET', d + '/revisions/1')).json.content, 'v3');
    app.emitted.length = 0;
    const restored = await req(editor, 'POST', d + '/revisions/1/restore', { version: 4 });
    assert.deepEqual([restored.status, restored.json.content, restored.json.version], [200, 'v3', 5]);
    assert.deepEqual(app.emitted, [{ docId: doc.id, event: 'saved', payload: { docId: doc.id, version: 5, hash: sha256('v3'), restored: true } }]);
    const list = (await req(owner, 'GET', d + '/revisions')).json;
    assert.deepEqual(list.map((r) => [r.number, r.kind, r.restoredFrom, r.byMe]), [[3, 'restore', 1, false], [2, 'before_restore', null, true], [1, 'checkpoint', null, true]]);
    const stale = await req(editor, 'POST', d + '/revisions/1/restore', { version: 4 });
    assert.deepEqual([stale.status, stale.json], [409, { error: 'Version conflict', currentVersion: 5 }]);
  } finally {
    await app.close();
  }
});

test('7c-4: a stored row that breaks an invariant answers 500, logged with the document id, kind="invariant"', async () => {
  const { app, owner, req, d, doc } = await setup();
  try {
    const realLoad = app.storage.documents.load;
    app.storage.documents.load = async (id) => ({ ...(await realLoad(id)), title: ' padded by hand' });
    const res = await req(owner, 'GET', d);
    assert.deepEqual([res.status, res.json], [500, { error: 'Internal error' }]);
    assert.deepEqual(app.metrics.errorKinds(), ['invariant']);
    assert.ok(app.lines.some((l) => l.msg && l.msg.includes(doc.id) && l.msg.includes('invariant')));
    app.storage.documents.load = realLoad;
  } finally {
    await app.close();
  }
});

test('7c-9: a 409 on PUT reaches the metrics with whether the document is shared; other answers carry nothing', async () => {
  const { app, owner, req, d } = await setup();
  try {
    const mine = (await req(owner, 'POST', '/api/docs', { title: 'mine' })).json;
    await req(owner, 'PUT', d, { content: 'x', version: 7 });
    await req(owner, 'PUT', `/api/docs/${mine.id}`, { content: 'x', version: 7 });
    await req(owner, 'PUT', `/api/docs/${mine.id}`, { content: 'x', version: 1 });
    const puts = app.metrics.calls.filter((c) => c[0] === 'recordHttp' && c[1].method === 'PUT' && c[1].route === '/api/docs/:id');
    assert.deepEqual(puts.map((c) => [c[1].status, c[1].saveConflict]), [[409, { shared: true }], [409, { shared: false }], [200, undefined]]);
  } finally {
    await app.close();
  }
});

test('after a lost write the domain answers again: a member removed meanwhile gets 404, not 409 (finding 2); a losing DELETE gets 404', async () => {
  const { app, owner, editor, req, d, doc } = await setup();
  try {
    const realSave = app.storage.documents.saveContent;
    app.storage.documents.saveContent = async () => {
      await app.storage.documents.changeAccess(doc.id, () => ({ revoke: editor.userId }));
      return null; // the write lost: someone else saved, and the owner removed the Editor meanwhile
    };
    const res = await req(editor, 'PUT', d, { content: 'x', version: 1 });
    assert.deepEqual([res.status, res.json], [404, { error: 'Document not found' }]);
    app.storage.documents.saveContent = realSave;
    const realDelete = app.storage.documents.delete;
    app.storage.documents.delete = async () => false; // another delete won the race
    assert.equal((await req(owner, 'DELETE', d)).status, 404);
    app.storage.documents.delete = realDelete;
  } finally {
    await app.close();
  }
});

test('access/me answers the caller\'s level from the domain; a non-member gets 404', async () => {
  const { app, owner, editor, req, d } = await setup();
  try {
    assert.deepEqual((await req(owner, 'GET', d + '/access/me')).json, { level: 'owner' });
    assert.deepEqual((await req(editor, 'GET', d + '/access/me')).json, { level: 'editor' });
    const stranger = await app.login();
    assert.equal((await req(stranger, 'GET', d + '/access/me')).status, 404);
  } finally {
    await app.close();
  }
});
