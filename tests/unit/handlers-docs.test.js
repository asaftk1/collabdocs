// AC3 (P3-D4): the document handlers on the in-memory storage, through the real pipeline (createApp on
// 127.0.0.1, no infrastructure). Focus: another user's document is 404, never 409 (C3), the read after a
// lost write, the version limit, the status order with the fault switch, and "saved".
// Phase 4c: the handlers call the domain and the plain-data port (P4-D7b, P4-D7c); the tests that injected
// failures into the removed findOne/updateWhere/list now inject them into load/saveContent/listForUser, with
// the same claims (old-claim -> new-test mapping in the 4c report).
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { startApp, sha256 } = require('../fakes/test-app');

const json = (cookie) => ({ cookie, 'Content-Type': 'application/json' });

async function setup() {
  const app = await startApp();
  const alice = await app.login();
  const bob = await app.login();
  const create = async (user, title) =>
    (await app.call('POST', '/api/docs', { headers: json(user.cookie), body: JSON.stringify({ title }) })).json;
  return { app, alice, bob, create };
}

test('list and create: each user lists only their own documents, newest first, with the summary shape', async () => {
  const { app, alice, bob, create } = await setup();
  try {
    const doc = await create(alice, '  Alice doc  ');
    assert.deepEqual(Object.keys(doc).sort(), ['content', 'createdAt', 'id', 'title', 'updatedAt', 'version']);
    assert.equal(doc.title, 'Alice doc');
    assert.equal(doc.version, 1);
    assert.equal(doc.content, '');
    await create(bob, 'Bob doc');
    app.clock.advance(10);
    const newer = await create(alice, 'Alice newer');
    const list = (await app.call('GET', '/api/docs', { headers: { cookie: alice.cookie } })).json;
    assert.deepEqual(list.map((d) => d.id), [newer.id, doc.id]);
    assert.deepEqual(Object.keys(list[0]).sort(), ['id', 'title', 'updatedAt']);
    assert.equal(list[0].updatedAt, newer.updatedAt);
    const empty = await app.call('POST', '/api/docs', { headers: json(alice.cookie), body: JSON.stringify({ title: '   ' }) });
    assert.deepEqual([empty.status, empty.json], [400, { error: 'Title is required' }]);
  } finally {
    await app.close();
  }
});

test('C3: another user\'s document answers 404 on GET, PUT (current or stale version) and DELETE, never 409', async () => {
  const { app, alice, bob, create } = await setup();
  try {
    const doc = await create(alice, 'private');
    const notFound = [404, { error: 'Document not found' }];
    let res = await app.call('GET', '/api/docs/' + doc.id, { headers: { cookie: bob.cookie } });
    assert.deepEqual([res.status, res.json], notFound);
    for (const version of [1, 2, 7]) {
      res = await app.call('PUT', '/api/docs/' + doc.id, { headers: json(bob.cookie), body: JSON.stringify({ content: 'x', version }) });
      assert.deepEqual([res.status, res.json], notFound, 'PUT with version ' + version);
    }
    res = await app.call('DELETE', '/api/docs/' + doc.id, { headers: { cookie: bob.cookie } });
    assert.deepEqual([res.status, res.json], notFound);
    // Alice's document is untouched and nothing was broadcast.
    const own = (await app.call('GET', '/api/docs/' + doc.id, { headers: { cookie: alice.cookie } })).json;
    assert.equal(own.version, 1);
    assert.equal(own.content, '');
    assert.deepEqual(app.emitted, []);
  } finally {
    await app.close();
  }
});

test('PUT: a write bumps the version and emits "saved"; a stale version answers 409 with the stored version', async () => {
  const { app, alice, create } = await setup();
  try {
    const doc = await create(alice, 'doc');
    app.clock.advance(10);
    let res = await app.call('PUT', '/api/docs/' + doc.id, { headers: json(alice.cookie), body: JSON.stringify({ content: 'v2', version: 1 }) });
    assert.equal(res.status, 200);
    assert.equal(res.json.version, 2);
    assert.equal(res.json.content, 'v2');
    assert.equal(res.json.createdAt, doc.createdAt);
    assert.ok(res.json.updatedAt > doc.updatedAt);
    assert.deepEqual(app.emitted, [{ docId: doc.id, event: 'saved', payload: { docId: doc.id, version: 2, hash: sha256('v2') } }]);
    res = await app.call('PUT', '/api/docs/' + doc.id, { headers: json(alice.cookie), body: JSON.stringify({ content: 'late', version: 1 }) });
    assert.deepEqual([res.status, res.json], [409, { error: 'Version conflict', currentVersion: 2 }]);
    assert.equal(app.emitted.length, 1, 'no "saved" without a write');
    for (const [body, error] of [
      [{ version: 2 }, 'Content must be a string'],
      [{ content: 'x' }, 'Version is required'],
      [{ content: 'x', version: 0 }, 'Version must be a positive integer'],
      [{ content: 'x', version: 2147483648 }, 'Version must be a positive integer']
    ]) {
      res = await app.call('PUT', '/api/docs/' + doc.id, { headers: json(alice.cookie), body: JSON.stringify(body) });
      assert.deepEqual([res.status, res.json], [400, { error }]);
    }
  } finally {
    await app.close();
  }
});

test('PUT: one read, then the write; a second read runs only after a lost write; if it fails, the answer is 503', async () => {
  const { app, alice, create } = await setup();
  try {
    const doc = await create(alice, 'doc');
    const realLoad = app.storage.documents.load;
    const realSave = app.storage.documents.saveContent;
    let loads = 0;
    app.storage.documents.load = async (id) => {
      loads++;
      return realLoad(id);
    };
    let res = await app.call('PUT', '/api/docs/' + doc.id, { headers: json(alice.cookie), body: JSON.stringify({ content: 'v2', version: 1 }) });
    assert.deepEqual([res.status, loads], [200, 1], 'a successful PUT reads once (P4-D5 5b-1) and writes once');
    // A concurrent save wins between our read and our write: the write finds another version (null).
    app.storage.documents.saveContent = async () => null;
    loads = 0;
    res = await app.call('PUT', '/api/docs/' + doc.id, { headers: json(alice.cookie), body: JSON.stringify({ content: 'x', version: 2 }) });
    assert.deepEqual([res.status, res.json, loads], [409, { error: 'Version conflict', currentVersion: 2 }, 2], 'the lost write is followed by one more read');
    // If that second read fails, the answer is 503.
    let calls = 0;
    app.storage.documents.load = async (id) => {
      calls++;
      if (calls === 2) throw new Error('lost the connection');
      return realLoad(id);
    };
    res = await app.call('PUT', '/api/docs/' + doc.id, { headers: json(alice.cookie), body: JSON.stringify({ content: 'x', version: 2 }) });
    assert.deepEqual([res.status, res.json, calls], [503, { error: 'Storage unavailable' }, 2]);
    app.storage.documents.load = realLoad;
    app.storage.documents.saveContent = realSave;
  } finally {
    await app.close();
  }
});

test('PUT at version 2147483647 answers as in Phase 2 without trying the write: 404, 409, or 503 at the limit', async () => {
  const { app, alice, bob, create } = await setup();
  try {
    const max = 2147483647;
    const put = (user, id) =>
      app.call('PUT', '/api/docs/' + id, { headers: json(user.cookie), body: JSON.stringify({ content: 'x', version: max }) });
    const doc = await create(alice, 'doc');
    let writes = 0;
    const realSave = app.storage.documents.saveContent;
    app.storage.documents.saveContent = async (...args) => {
      writes++;
      return realSave(...args);
    };
    let res = await put(alice, '11111111-2222-4333-8444-555555555555');
    assert.deepEqual([res.status, res.json], [404, { error: 'Document not found' }], 'missing');
    res = await put(bob, doc.id);
    assert.deepEqual([res.status, res.json], [404, { error: 'Document not found' }], 'another user\'s document (C3)');
    res = await put(alice, doc.id);
    assert.deepEqual([res.status, res.json], [409, { error: 'Version conflict', currentVersion: 1 }], 'stored version differs');
    assert.equal(writes, 0, 'no write is tried at the limit');
    // The stored version at the limit: no port method can raise it that far, so the load is stubbed.
    const realLoad = app.storage.documents.load;
    app.storage.documents.load = async (id) => ({ ...(await realLoad(id)), version: max });
    res = await put(alice, doc.id);
    assert.deepEqual([res.status, res.json], [503, { error: 'Storage unavailable' }], 'equal version: the overflow, as in Phase 2');
    assert.equal(writes, 0);
    assert.deepEqual(app.metrics.errorKinds(), ['storage']);
    const line = app.lines.find((l) => l.msg === 'storage error');
    assert.equal(line.error, 'integer out of range');
    assert.deepEqual(app.emitted, []);
    app.storage.documents.load = realLoad;
    app.storage.documents.saveContent = realSave;
  } finally {
    await app.close();
  }
});

test('DELETE: 204 for the owner, then 404', async () => {
  const { app, alice, create } = await setup();
  try {
    const doc = await create(alice, 'doc');
    assert.equal((await app.call('DELETE', '/api/docs/' + doc.id, { headers: { cookie: alice.cookie } })).status, 204);
    const res = await app.call('DELETE', '/api/docs/' + doc.id, { headers: { cookie: alice.cookie } });
    assert.deepEqual([res.status, res.json], [404, { error: 'Document not found' }]);
    assert.equal((await app.call('GET', '/api/docs/' + doc.id, { headers: { cookie: alice.cookie } })).status, 404);
  } finally {
    await app.close();
  }
});

test('status order with the fault switch: 401 without a cookie, 503 when the lookup fails, 401 when expired', async () => {
  const { app, alice } = await setup();
  try {
    assert.equal((await app.call('GET', '/api/docs')).status, 401);
    app.storage.down = true;
    assert.equal((await app.call('GET', '/api/docs')).status, 401, 'no cookie: 401 without storage');
    let res = await app.call('GET', '/api/docs', { headers: { cookie: alice.cookie } });
    assert.deepEqual([res.status, res.json], [503, { error: 'Storage unavailable' }]);
    app.storage.down = false;
    // A storage failure inside the route (after a good session check) is also 503.
    const realList = app.storage.documents.listForUser;
    app.storage.documents.listForUser = async () => {
      throw new Error('lost the connection');
    };
    res = await app.call('GET', '/api/docs', { headers: { cookie: alice.cookie } });
    assert.deepEqual([res.status, res.json], [503, { error: 'Storage unavailable' }]);
    app.storage.documents.listForUser = realList;
    assert.equal((await app.call('GET', '/api/docs', { headers: { cookie: alice.cookie } })).status, 200);
    app.clock.advance(3600 * 1000);
    res = await app.call('GET', '/api/docs', { headers: { cookie: alice.cookie } });
    assert.deepEqual([res.status, res.json], [401, { error: 'Authentication required' }], 'the session expired (fake clock)');
    assert.deepEqual(app.metrics.errorKinds(), ['storage', 'storage']);
  } finally {
    await app.close();
  }
});

test('logout: disconnects the session\'s sockets, deletes the session, clears the cookie; /me then 401', async () => {
  const { app, alice } = await setup();
  try {
    const me = await app.call('GET', '/api/auth/me', { headers: { cookie: alice.cookie } });
    assert.deepEqual([me.status, me.json.id], [200, alice.userId]);
    const res = await app.call('POST', '/api/auth/logout', { headers: json(alice.cookie), body: '{}' });
    assert.equal(res.status, 204, 'no WorkOS session behind this one: no logout URL');
    assert.match(res.headers.get('set-cookie'), /^sid=; HttpOnly; SameSite=Lax; Path=\/; Max-Age=0/);
    assert.deepEqual(app.disconnected, [sha256(alice.token)]);
    assert.equal(await app.storage.sessions.findLive(sha256(alice.token)), null);
    assert.equal((await app.call('GET', '/api/auth/me', { headers: { cookie: alice.cookie } })).status, 401);
  } finally {
    await app.close();
  }
});
