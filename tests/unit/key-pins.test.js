// P5-D2 characterization (5a): key pins for the two shapes no prior test pinned (phase5-plan.md 5.1): the
// answer of PUT /api/docs/:id/access and the revision detail. Like the existing pins they compare the sorted
// key set (order is the golden tests' job), written and seen passing against the Phase 4 handlers (91fe0fd).
// This file is pinned by content hash in tests/unit/phase4-tests-unchanged.test.js (P5-D6 amendment,
// 2026-11-22): it may not change in Phase 5.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { startApp } = require('../fakes/test-app');

const MIN = 60 * 1000;

async function setup() {
  const app = await startApp();
  const owner = await app.login();
  const editor = await app.login();
  const req = (user, method, path, body) => app.call(method, path, {
    headers: body === undefined ? { cookie: user.cookie } : { cookie: user.cookie, 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body)
  });
  const doc = (await req(owner, 'POST', '/api/docs', { title: 'pins' })).json;
  return { app, owner, editor, req, d: '/api/docs/' + doc.id };
}

test('key pin: the PUT .../access answer is { userId, email, level, grantedAt }', async () => {
  const { app, editor, owner, req, d } = await setup();
  try {
    const res = await req(owner, 'PUT', d + '/access', { email: 'user2@example.test', level: 'viewer' });
    assert.equal(res.status, 200);
    assert.deepEqual(Object.keys(res.json).sort(), ['email', 'grantedAt', 'level', 'userId']);
    assert.equal(res.json.userId, editor.userId);
  } finally {
    await app.close();
  }
});

test('key pin: the revision detail is the summary keys plus content', async () => {
  const { app, owner, req, d } = await setup();
  try {
    await req(owner, 'PUT', d, { content: 'a', version: 1 });
    app.clock.advance(10 * MIN);
    await req(owner, 'PUT', d, { content: 'b', version: 2 });
    const res = await req(owner, 'GET', d + '/revisions/1');
    assert.equal(res.status, 200);
    assert.deepEqual(Object.keys(res.json).sort(), ['byMe', 'content', 'createdAt', 'docVersion', 'kind', 'number', 'restoredFrom']);
    assert.equal(res.json.content, 'a');
  } finally {
    await app.close();
  }
});
