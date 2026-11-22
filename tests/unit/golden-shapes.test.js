// P5-D2 characterization (5a): the exact JSON bytes, key order included, of the six response shapes, written
// and seen passing against the Phase 4 handlers (91fe0fd) before Phase 5 moves the mapping into the
// application layer. Every route that answers one of the shapes is called once through the real pipeline
// (tests/fakes/test-app.js, in-memory, fake clock), and its raw body is compared with a literal string.
// A key reorder fails here on purpose (P5-D2 tradeoff). This file is pinned by content hash in
// tests/unit/phase4-tests-unchanged.test.js (P5-D6 amendment, 2026-11-22): it may not change in Phase 5.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { startApp } = require('../fakes/test-app');

const MIN = 60 * 1000;
const t = (ms) => new Date(Date.parse('2026-01-01T00:00:00.000Z') + ms).toISOString();
const raw = {};
let app, ids;

before(async () => {
  app = await startApp();
  const owner = await app.login();
  const editor = await app.login();
  const req = async (user, method, path, body) => {
    const res = await app.call(method, path, {
      headers: body === undefined ? { cookie: user.cookie } : { cookie: user.cookie, 'Content-Type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body)
    });
    assert.ok(res.status < 300, method + ' ' + path + ' answered ' + res.status);
    return res.text;
  };
  raw.create = await req(owner, 'POST', '/api/docs', { title: 'golden' });
  const docId = JSON.parse(raw.create).id;
  const d = '/api/docs/' + docId;
  ids = { docId, ownerId: owner.userId, editorId: editor.userId };
  raw.share = await req(owner, 'PUT', d + '/access', { email: 'user2@example.test', level: 'editor' });
  raw.accessList = await req(owner, 'GET', d + '/access');
  raw.me = await req(editor, 'GET', d + '/access/me');
  raw.save = await req(owner, 'PUT', d, { content: 'v2', version: 1 });
  app.clock.advance(9 * MIN);
  await req(owner, 'PUT', d, { content: 'v3', version: 2 });
  app.clock.advance(1 * MIN);
  await req(owner, 'PUT', d, { content: 'v4', version: 3 }); // the 10-minute checkpoint keeps 'v3' (revision 1)
  raw.detail = await req(owner, 'GET', d + '/revisions/1');
  app.clock.advance(1 * MIN);
  raw.restore = await req(editor, 'POST', d + '/revisions/1/restore', { version: 4 });
  raw.revisions = await req(owner, 'GET', d + '/revisions');
  raw.get = await req(owner, 'GET', d);
  raw.list = await req(owner, 'GET', '/api/docs');
});

after(() => app.close());

test('golden: document shape on create, read, save and restore', () => {
  const { docId } = ids;
  assert.match(docId, /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);
  assert.equal(raw.create, `{"id":"${docId}","title":"golden","content":"","version":1,"createdAt":"${t(0)}","updatedAt":"${t(0)}"}`);
  assert.equal(raw.save, `{"id":"${docId}","title":"golden","content":"v2","version":2,"createdAt":"${t(0)}","updatedAt":"${t(0)}"}`);
  assert.equal(raw.restore, `{"id":"${docId}","title":"golden","content":"v3","version":5,"createdAt":"${t(0)}","updatedAt":"${t(11 * MIN)}"}`);
  assert.equal(raw.get, raw.restore);
});

test('golden: list item shape', () => {
  assert.equal(raw.list, `[{"id":"${ids.docId}","title":"golden","updatedAt":"${t(11 * MIN)}"}]`);
});

test('golden: my-access shape', () => {
  assert.equal(raw.me, '{"level":"editor"}');
});

test('golden: access entry shape, on the list and on the share answer', () => {
  const entry = `{"userId":"${ids.editorId}","email":"user2@example.test","level":"editor","grantedAt":"${t(0)}"}`;
  assert.equal(raw.share, entry);
  assert.equal(raw.accessList, `[${entry}]`);
});

test('golden: revision summary shape', () => {
  assert.equal(raw.revisions, '[' + [
    `{"number":3,"kind":"restore","restoredFrom":1,"docVersion":5,"createdAt":"${t(11 * MIN)}","byMe":false}`,
    `{"number":2,"kind":"before_restore","restoredFrom":null,"docVersion":4,"createdAt":"${t(11 * MIN)}","byMe":true}`,
    `{"number":1,"kind":"checkpoint","restoredFrom":null,"docVersion":3,"createdAt":"${t(10 * MIN)}","byMe":true}`
  ].join(',') + ']');
});

test('golden: revision detail shape (the summary plus content)', () => {
  assert.equal(raw.detail, `{"number":1,"kind":"checkpoint","restoredFrom":null,"docVersion":3,"createdAt":"${t(10 * MIN)}","byMe":true,"content":"v3"}`);
});
