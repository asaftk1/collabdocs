// P5-D4 deliberate behaviour change, with the P5-D4 amendment (2026-11-22): an effect that throws after a
// committed write never turns it into an error answer. The write answers as usual (200 / 204), the error
// is logged once, and it counts in app_errors_total with the existing kind "unhandled" (alerting keeps
// seeing it; no metric contract change). In Phase 4 a synchronous throw here answered 503.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { startApp } = require('../fakes/test-app');

const json = (cookie) => ({ cookie, 'Content-Type': 'application/json' });
const effectLines = (app) => app.lines.filter((l) => l.level === 'error' && String(l.msg).startsWith('effect failed'));

test('a save whose broadcast throws answers 200, logs one line and counts kind="unhandled"; the write is stored', async () => {
  const app = await startApp();
  try {
    const user = await app.login();
    const doc = (await app.call('POST', '/api/docs', { headers: json(user.cookie), body: JSON.stringify({ title: 't' }) })).json;
    app.realtime.broadcastToDoc = () => {
      throw new Error('socket layer broke');
    };
    const res = await app.call('PUT', '/api/docs/' + doc.id, { headers: json(user.cookie), body: JSON.stringify({ content: 'kept', version: 1 }) });
    assert.deepEqual([res.status, res.json.version, res.json.content], [200, 2, 'kept']);
    assert.equal(effectLines(app).length, 1);
    assert.deepEqual(app.metrics.errorKinds(), ['unhandled']);
    const stored = (await app.call('GET', '/api/docs/' + doc.id, { headers: { cookie: user.cookie } })).json;
    assert.equal(stored.version, 2);
  } finally {
    await app.close();
  }
});

test('a delete whose disconnect throws answers 204, logs one line and counts kind="unhandled"', async () => {
  const app = await startApp();
  try {
    const user = await app.login();
    const doc = (await app.call('POST', '/api/docs', { headers: json(user.cookie), body: JSON.stringify({ title: 't' }) })).json;
    app.realtime.disconnectFromDoc = () => {
      throw new Error('socket layer broke');
    };
    const res = await app.call('DELETE', '/api/docs/' + doc.id, { headers: { cookie: user.cookie } });
    assert.equal(res.status, 204);
    assert.equal(effectLines(app).length, 1);
    assert.deepEqual(app.metrics.errorKinds(), ['unhandled']);
  } finally {
    await app.close();
  }
});

// 5c review finding 1: the login route stays synchronous, so an unexpected throw keeps its Phase 4 answer.
test('login: an unexpected throw from the provider URL answers 500 "Internal error" (kind unhandled), not a storage 503', async () => {
  const app = await startApp();
  try {
    app.identity.authorizationUrl = () => {
      throw new Error('provider SDK broke');
    };
    const res = await app.call('GET', '/api/auth/login');
    assert.deepEqual([res.status, res.json], [500, { error: 'Internal error' }]);
    assert.deepEqual(app.metrics.errorKinds(), ['unhandled']);
  } finally {
    await app.close();
  }
});
