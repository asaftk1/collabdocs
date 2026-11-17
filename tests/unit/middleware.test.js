// Phase 3 AC2 (P3-C, P3-D3): request ID, structured logging and error mapping are handled once in the
// middleware pipeline. Runs with no infrastructure (NFR1): createApp(deps) on 127.0.0.1 inside this
// process, with a hand-written pool stub (the in-memory repositories arrive in 3b) and a recording
// metrics stub. Nothing outside the test process is reached.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const express = require('express');
const { createApp } = require('../../src/app');
const { createLog } = require('../../src/log');
const { errorMapper, route } = require('../../src/http/middleware/error-mapper');
const errors = require('../../src/errors');

const uuidRe = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const session = 'sid=' + 'a'.repeat(64);
const docId = '11111111-2222-4333-8444-555555555555';
const accessKeys = ['durationMs', 'instance', 'level', 'method', 'path', 'status', 'ts'];

function recordingMetrics() {
  const calls = [];
  const rec = (name) => (...args) => calls.push([name, ...args]);
  return {
    calls,
    errorKinds: () => calls.filter((c) => c[0] === 'countError').map((c) => c[1]),
    recordHttp: rec('recordHttp'),
    recordLogin: rec('recordLogin'),
    recordWorkosCall: rec('recordWorkosCall'),
    countError: rec('countError'),
    countPubsubError: rec('countPubsubError'),
    connectionSource: rec('connectionSource'),
    render: async () => ({ contentType: 'text/plain', body: '' })
  };
}

// pool.query is answered by `answer(sql, params)`; a throw becomes a rejected query (storage down).
function stubPool(answer) {
  return {
    async query(sql, params) {
      return answer(sql, params);
    }
  };
}

// A live session for the cookie above, and everything else from `rest`.
function withSession(rest = () => ({ rows: [] })) {
  return (sql, params) =>
    sql.includes('FROM sessions WHERE token_hash') ? { rows: [{ user_id: 'u1' }] } : rest(sql, params);
}

async function startApp(answer = withSession()) {
  const lines = [];
  const metrics = recordingMetrics();
  const log = createLog({ instance: 'unit', countError: metrics.countError, write: (l) => lines.push(JSON.parse(l)) });
  const emitted = [];
  const io = () => ({ to: () => ({ emit: (...a) => emitted.push(a) }), in: () => ({ disconnectSockets() {} }) });
  const app = createApp({
    config: {
      instance: 'unit',
      staticDir: path.join(__dirname, '..', '..', 'public'),
      secureCookie: false,
      publicOrigin: 'http://localhost:3000',
      workos: { apiUrl: 'http://127.0.0.1:9', apiKey: 'sk_test_unit', clientId: 'client_unit' }
    },
    log,
    metrics,
    pool: stubPool(answer),
    io
  });
  const server = await new Promise((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  const base = 'http://127.0.0.1:' + server.address().port;
  // The access line is written on 'finish'; give it a tick before reading the log.
  const call = async (method, urlPath, { headers = {}, body } = {}) => {
    const res = await fetch(base + urlPath, { method, headers, body, redirect: 'manual' });
    const text = await res.text();
    await new Promise((r) => setImmediate(r));
    let json = null;
    try {
      json = JSON.parse(text);
    } catch (err) {
      // not JSON
    }
    return { status: res.status, headers: res.headers, text, json };
  };
  return { call, lines, metrics, emitted, close: () => new Promise((r) => server.close(r)) };
}

test('a request ID is generated, returned in X-Request-Id (C15), and the access line keeps its seven keys', async () => {
  const app = await startApp();
  try {
    const res = await app.call('GET', '/metrics');
    assert.equal(res.status, 200);
    assert.match(res.headers.get('x-request-id'), uuidRe);
    const access = app.lines.filter((l) => l.method);
    assert.equal(access.length, 1);
    assert.deepEqual(Object.keys(access[0]).sort(), accessKeys);
    const other = await app.call('GET', '/metrics');
    assert.notEqual(other.headers.get('x-request-id'), res.headers.get('x-request-id'), 'a new ID per request');
  } finally {
    await app.close();
  }
});

test('a valid inbound X-Request-Id is reused; a malformed one is replaced', async () => {
  const app = await startApp();
  try {
    const good = 'edge-1.abc_DEF-9';
    assert.equal((await app.call('GET', '/metrics', { headers: { 'X-Request-Id': good } })).headers.get('x-request-id'), good);
    const max = 'a'.repeat(128);
    assert.equal((await app.call('GET', '/metrics', { headers: { 'X-Request-Id': max } })).headers.get('x-request-id'), max);
    for (const bad of ['a'.repeat(129), 'has space', 'semi;colon', '<script>', 'ünicode']) {
      const res = await app.call('GET', '/metrics', { headers: { 'X-Request-Id': bad } }).catch(() => null);
      if (res === null) continue; // fetch itself refuses some header values; nothing reached the app
      const id = res.headers.get('x-request-id');
      assert.notEqual(id, bad);
      assert.match(id, uuidRe, 'replaced by a new UUID: ' + bad);
    }
  } finally {
    await app.close();
  }
});

test('the header is set on every kind of answer: 401, 404 (Express default), static, redirect', async () => {
  const app = await startApp(() => ({ rows: [] }));
  try {
    for (const [method, p] of [['GET', '/api/docs'], ['GET', '/nope'], ['GET', '/login.html'], ['GET', '/api/auth/login']]) {
      const res = await app.call(method, p);
      assert.match(res.headers.get('x-request-id'), uuidRe, method + ' ' + p);
    }
  } finally {
    await app.close();
  }
});

test('the same request ID appears on the error line of that request, not on its access line', async () => {
  const app = await startApp(() => {
    throw new Error('connection refused');
  });
  try {
    const res = await app.call('GET', '/api/docs', { headers: { cookie: session } });
    assert.equal(res.status, 503);
    assert.deepEqual(res.json, { error: 'Storage unavailable' });
    const id = res.headers.get('x-request-id');
    const errorLine = app.lines.find((l) => l.msg === 'storage error');
    assert.ok(errorLine, 'the storage failure is logged');
    assert.equal(errorLine.requestId, id);
    assert.equal(errorLine.error, 'connection refused', 'the driver error is the logged cause');
    assert.deepEqual(Object.keys(errorLine).slice(0, 3), ['ts', 'level', 'instance']);
    const access = app.lines.find((l) => l.method);
    assert.deepEqual(Object.keys(access).sort(), accessKeys);
    assert.equal(access.level, 'error');
    assert.deepEqual(app.metrics.errorKinds(), ['storage']);
  } finally {
    await app.close();
  }
});

test('each error type maps to its exact Phase 2 status and body', async () => {
  const app = express();
  const throwing = {
    validation: new errors.ValidationError('Title is required'),
    unauth: new errors.UnauthenticatedError(),
    notfound: new errors.NotFoundError(),
    conflict: new errors.ConflictError(7),
    storage: new errors.StorageUnavailableError(new Error('db down')),
    plain: new errors.AppError(415, { error: 'Content-Type must be application/json' })
  };
  for (const [name, err] of Object.entries(throwing)) {
    app.get('/' + name, route(async () => {
      throw err;
    }));
  }
  app.get('/unknown-in-route', route(async () => {
    throw new TypeError('a bug in a handler');
  }));
  app.get('/unknown-elsewhere', (req, res, next) => next(new TypeError('a bug outside a route')));
  const lines = [];
  const kinds = [];
  app.use(errorMapper({ log: createLog({ instance: 'unit', countError: (k) => kinds.push(k), write: (l) => lines.push(JSON.parse(l)) }) }));
  const server = await new Promise((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  const get = async (p) => {
    const res = await fetch('http://127.0.0.1:' + server.address().port + p);
    return { status: res.status, body: await res.json() };
  };
  try {
    assert.deepEqual(await get('/validation'), { status: 400, body: { error: 'Title is required' } });
    assert.deepEqual(await get('/unauth'), { status: 401, body: { error: 'Authentication required' } });
    assert.deepEqual(await get('/notfound'), { status: 404, body: { error: 'Document not found' } });
    assert.deepEqual(await get('/conflict'), { status: 409, body: { error: 'Version conflict', currentVersion: 7 } });
    assert.deepEqual(await get('/storage'), { status: 503, body: { error: 'Storage unavailable' } });
    assert.deepEqual(await get('/plain'), { status: 415, body: { error: 'Content-Type must be application/json' } });
    assert.deepEqual(kinds, ['storage'], 'only the storage error is counted so far');
    // Unknown rejection inside a route handler: 503 "Storage unavailable", kind=storage (Phase 2 handle()).
    assert.deepEqual(await get('/unknown-in-route'), { status: 503, body: { error: 'Storage unavailable' } });
    assert.deepEqual(kinds, ['storage', 'storage']);
    assert.ok(lines.some((l) => l.msg === 'storage error' && l.error === 'a bug in a handler'));
    // Anything else unknown reaching the mapper: 500 "Internal error", kind=unhandled.
    assert.deepEqual(await get('/unknown-elsewhere'), { status: 500, body: { error: 'Internal error' } });
    assert.deepEqual(kinds, ['storage', 'storage', 'unhandled']);
    assert.ok(lines.some((l) => l.msg === 'unhandled error' && l.error === 'a bug outside a route'));
  } finally {
    await new Promise((r) => server.close(r));
  }
});

test('through the pipeline: status order 401 -> 503 -> 401 -> 415 -> 400, body parser 400/413, Express 404', async () => {
  let sessionsDown = false;
  let sessionLive = true;
  const app = await startApp((sql) => {
    if (sql.includes('FROM sessions WHERE token_hash')) {
      if (sessionsDown) throw new Error('db down');
      return { rows: sessionLive ? [{ user_id: 'u1' }] : [] };
    }
    return { rows: [] };
  });
  const auth = { cookie: session };
  const json = { ...auth, 'Content-Type': 'application/json' };
  try {
    // 1. no cookie: 401 before anything else, even with a bad id, a wrong content type and a bad body
    let res = await app.call('PUT', '/api/docs/not-a-uuid', { headers: { 'Content-Type': 'text/plain' }, body: '{' });
    assert.deepEqual([res.status, res.json], [401, { error: 'Authentication required' }]);
    // 2. the session lookup fails: 503
    sessionsDown = true;
    res = await app.call('PUT', '/api/docs/not-a-uuid', { headers: { ...auth, 'Content-Type': 'text/plain' }, body: '{' });
    assert.deepEqual([res.status, res.json], [503, { error: 'Storage unavailable' }]);
    sessionsDown = false;
    // 3. no valid session: 401
    sessionLive = false;
    res = await app.call('PUT', '/api/docs/not-a-uuid', { headers: { ...auth, 'Content-Type': 'text/plain' }, body: '{' });
    assert.deepEqual([res.status, res.json], [401, { error: 'Authentication required' }]);
    sessionLive = true;
    // 4. then JSON-only: 415
    res = await app.call('PUT', '/api/docs/not-a-uuid', { headers: { ...auth, 'Content-Type': 'text/plain' }, body: '{' });
    assert.deepEqual([res.status, res.json], [415, { error: 'Content-Type must be application/json' }]);
    // 5. then the body parser: 400 / 413
    res = await app.call('PUT', '/api/docs/not-a-uuid', { headers: json, body: '{' });
    assert.deepEqual([res.status, res.json], [400, { error: 'Invalid JSON body' }]);
    res = await app.call('POST', '/api/docs', { headers: json, body: JSON.stringify({ title: 'x'.repeat(200 * 1024) }) });
    assert.deepEqual([res.status, res.json], [413, { error: 'Request body too large' }]);
    // 6. then the route's own validation
    res = await app.call('PUT', '/api/docs/not-a-uuid', { headers: json, body: '{}' });
    assert.deepEqual([res.status, res.json], [400, { error: 'Invalid document id' }]);
    // A body-parser error that is none of the above keeps the Phase 2 500 path.
    res = await app.call('POST', '/api/docs', { headers: { ...auth, 'Content-Type': 'application/json; charset=klingon' }, body: '{}' });
    assert.deepEqual([res.status, res.json], [500, { error: 'Internal error' }]);
    // Unknown paths keep Express's default 404 (HTML, not a JSON body).
    res = await app.call('GET', '/no/such/path');
    assert.equal(res.status, 404);
    assert.match(res.headers.get('content-type'), /text\/html/);
    assert.match(res.text, /Cannot GET \/no\/such\/path/);
    assert.deepEqual(app.metrics.errorKinds(), ['storage', 'unhandled']);
  } finally {
    await app.close();
  }
});

test('PUT: "not updated" is told apart by a second read: 404 when missing or foreign, 409 with the version', async () => {
  let current = [];
  const app = await startApp(withSession((sql) => {
    if (sql.startsWith('UPDATE documents')) return { rows: [] };
    if (sql.startsWith('SELECT version FROM documents')) return { rows: current };
    return { rows: [] };
  }));
  const headers = { cookie: session, 'Content-Type': 'application/json' };
  const body = JSON.stringify({ content: 'x', version: 1 });
  try {
    let res = await app.call('PUT', '/api/docs/' + docId, { headers, body });
    assert.deepEqual([res.status, res.json], [404, { error: 'Document not found' }]);
    current = [{ version: 4 }];
    res = await app.call('PUT', '/api/docs/' + docId, { headers, body });
    assert.deepEqual([res.status, res.json], [409, { error: 'Version conflict', currentVersion: 4 }]);
    assert.deepEqual(app.emitted, [], 'no "saved" without a write');
  } finally {
    await app.close();
  }
});
