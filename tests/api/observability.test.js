// D5 / FR4: JSON logs, /healthz and /metrics.
// Part 1 runs against the real replicas (API_URLS). Part 2 starts its own app process with an
// unreachable database, which makes request counts, errors and log lines exactly predictable.
const test = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const net = require('node:net');
const path = require('node:path');
const { clients, api } = require('../helpers/http');

const nilId = '00000000-0000-4000-8000-000000000000';

function freePort() {
  return new Promise((resolve) => {
    const s = net.createServer();
    s.listen(0, () => {
      const p = s.address().port;
      s.close(() => resolve(p));
    });
  });
}

// An app process whose database cannot be used; every storage request answers 503.
// By default the database port is closed; pass a URL to point it somewhere else.
async function startBrokenApp(databaseUrl) {
  const port = await freePort();
  const dbPort = await freePort();
  const child = spawn('node', [path.join(__dirname, '..', '..', 'server.js')], {
    env: {
      ...process.env,
      PORT: String(port),
      INSTANCE_NAME: 'obs-test',
      DATABASE_URL: databaseUrl || 'postgres://u:p@127.0.0.1:' + dbPort + '/none'
    },
    stdio: ['ignore', 'pipe', 'pipe']
  });
  const lines = [];
  let buffer = '';
  child.stdout.on('data', (d) => {
    buffer += String(d);
    const parts = buffer.split('\n');
    buffer = parts.pop();
    lines.push(...parts.filter(Boolean));
  });
  const exited = new Promise((resolve) => child.on('exit', (code) => resolve(code)));
  const deadline = Date.now() + 5000;
  while (!lines.some((l) => l.includes('CollabDocs running'))) {
    if (Date.now() > deadline) {
      child.kill('SIGKILL');
      throw new Error('app did not start; output: ' + lines.join('\n'));
    }
    await new Promise((r) => setTimeout(r, 25));
  }
  // Phase 2 (intentional regression: auth): `client` carries a well-formed session cookie, so its
  // document requests reach the session lookup and fail there with 503 (storage error), as before.
  // `anonymous` has no cookie: its document requests get 401 without the database (a client error,
  // like the 400s these tests used before Phase 2).
  const base = 'http://localhost:' + port;
  return {
    client: api(base, { cookie: 'sid=' + 'f'.repeat(64) }),
    anonymous: api(base, { auth: 'none' }),
    lines,
    child,
    exited
  };
}

// ---------- Part 1: the real replicas ----------

test('every replica reports healthy and names itself', async () => {
  for (const client of clients) {
    const res = await client.get('/healthz');
    assert.equal(res.status, 200);
    assert.equal(res.body.status, 'ok');
    assert.equal(typeof res.body.instance, 'string');
    assert.ok(res.body.instance.length > 0);
  }
  if (clients.length === 2 && clients[0].base.includes('/_replica/')) {
    assert.equal((await clients[0].get('/healthz')).body.instance, 'app1');
    assert.equal((await clients[1].get('/healthz')).body.instance, 'app2');
  }
});

test('metrics move with traffic on a real replica and have the documented shape', async () => {
  const client = clients[0];
  const before = (await client.get('/metrics')).body;
  assert.deepEqual(Object.keys(before).sort(), ['instance', 'latencyMs', 'requests', 'uptimeSeconds']);
  assert.deepEqual(Object.keys(before.requests).sort(), ['errors', 'total']);
  assert.deepEqual(Object.keys(before.latencyMs).sort(), ['p95', 'sampleSize']);
  const sent = 15;
  for (let i = 0; i < sent; i++) {
    assert.equal((await client.get('/api/docs/' + nilId)).status, 404);
  }
  const after = (await client.get('/metrics')).body;
  // Other test files may send traffic to the same replica at the same time, so only a lower bound is exact.
  assert.ok(after.requests.total >= before.requests.total + sent);
  assert.ok(after.latencyMs.sampleSize >= 1 && after.latencyMs.sampleSize <= 1000);
  assert.equal(typeof after.latencyMs.p95, 'number');
  assert.ok(after.latencyMs.p95 >= 0);
  assert.ok(after.uptimeSeconds >= 0);
  assert.equal(after.instance, before.instance);
});

// ---------- Part 2: an app with an unreachable database ----------

test('/healthz returns 503 within about a second when storage is unreachable', async () => {
  const app = await startBrokenApp();
  try {
    const t = Date.now();
    const res = await app.client.get('/healthz');
    const ms = Date.now() - t;
    assert.equal(res.status, 503);
    assert.deepEqual(res.body, { status: 'unavailable', instance: 'obs-test' });
    assert.ok(ms < 1600, 'answered in ' + ms + ' ms');
  } finally {
    app.child.kill('SIGKILL');
  }
});

test('metrics count requests and 5xx errors exactly; probes are not counted; the p95 window is 1000', async () => {
  const app = await startBrokenApp();
  try {
    for (let i = 0; i < 5; i++) {
      assert.equal((await app.client.get('/api/docs/' + nilId)).status, 503); // storage error
    }
    for (let i = 0; i < 3; i++) {
      assert.equal((await app.anonymous.get('/api/docs/not-a-uuid')).status, 401); // client error, not an error count
    }
    await app.client.get('/healthz');
    await app.client.get('/healthz');
    await app.client.get('/metrics');
    const m = (await app.client.get('/metrics')).body;
    assert.equal(m.instance, 'obs-test');
    assert.equal(m.requests.total, 8, 'healthz and metrics are not counted');
    assert.equal(m.requests.errors, 5, 'only 5xx responses are errors');
    assert.equal(m.latencyMs.sampleSize, 8);
    assert.equal(typeof m.latencyMs.p95, 'number');

    // Sliding window: 1100 more quick requests, but only the latest 1000 latencies are kept.
    for (let batch = 0; batch < 22; batch++) {
      await Promise.all(Array.from({ length: 50 }, () => app.anonymous.get('/api/docs/not-a-uuid')));
    }
    const after = (await app.client.get('/metrics')).body;
    assert.equal(after.requests.total, 1108);
    assert.equal(after.requests.errors, 5);
    assert.equal(after.latencyMs.sampleSize, 1000);
  } finally {
    app.child.kill('SIGKILL');
  }
});

test('stdout is structured JSON: one line per request plus startup and shutdown lines', async () => {
  const app = await startBrokenApp();
  await app.anonymous.get('/api/docs/not-a-uuid?secret=1'); // 401 (no session)
  await app.client.get('/api/docs/' + nilId); // 503
  await app.client.get('/healthz');
  app.child.kill('SIGTERM');
  assert.equal(await app.exited, 0, 'graceful exit on SIGTERM');

  const parsed = app.lines.map((l) => {
    let obj;
    assert.doesNotThrow(() => { obj = JSON.parse(l); }, 'every line is JSON: ' + l);
    return obj;
  });
  for (const line of parsed) {
    assert.ok(!Number.isNaN(Date.parse(line.ts)), 'ts is a timestamp');
    assert.ok(['info', 'warn', 'error'].includes(line.level));
    assert.equal(line.instance, 'obs-test');
  }
  assert.ok(parsed.some((l) => l.msg === 'CollabDocs running' && typeof l.port === 'number'));
  assert.ok(parsed.some((l) => l.msg === 'shutting down'));

  const requestLines = parsed.filter((l) => l.method);
  for (const line of requestLines) {
    assert.deepEqual(Object.keys(line).sort(), ['durationMs', 'instance', 'level', 'method', 'path', 'status', 'ts']);
    assert.equal(typeof line.durationMs, 'number');
  }
  const bad = requestLines.find((l) => l.path === '/api/docs/not-a-uuid');
  assert.ok(bad, 'the path is logged without its query string');
  assert.equal(bad.status, 401);
  assert.equal(bad.level, 'info');
  const down = requestLines.find((l) => l.path === '/api/docs/' + nilId);
  assert.equal(down.status, 503);
  assert.equal(down.level, 'error');
  assert.ok(parsed.some((l) => l.msg === 'storage error'), 'the storage failure itself is logged');
  assert.ok(requestLines.some((l) => l.path === '/healthz' && l.status === 503));
});

test('/healthz gives up after about 1 s when the database accepts connections but never answers', async () => {
  // A fake database: accepts the TCP connection and then says nothing.
  const sockets = [];
  const fake = net.createServer((socket) => {
    sockets.push(socket);
    socket.on('error', () => {});
  });
  await new Promise((resolve) => fake.listen(0, '127.0.0.1', resolve));
  const app = await startBrokenApp('postgres://u:p@127.0.0.1:' + fake.address().port + '/none');
  try {
    const t = Date.now();
    const res = await app.client.get('/healthz');
    const ms = Date.now() - t;
    assert.equal(res.status, 503);
    assert.deepEqual(res.body, { status: 'unavailable', instance: 'obs-test' });
    // The pool itself would only give up after 2 s, so an answer near 1 s proves the health timer fired.
    assert.ok(ms >= 900 && ms < 1600, 'answered after ' + ms + ' ms');
    assert.ok(sockets.length >= 1, 'the app really did connect to the fake database');
    // The abandoned connection attempt fails later (about 2 s). The app must survive that, and keep answering.
    await new Promise((resolve) => setTimeout(resolve, 2500));
    assert.equal(app.child.exitCode, null, 'the app is still running');
    assert.equal((await app.client.get('/healthz')).status, 503);
  } finally {
    app.child.kill('SIGKILL');
    sockets.forEach((s) => s.destroy());
    fake.close();
  }
});

test('requests marked X-Probe (Docker/nginx healthchecks) are neither logged nor counted; operator calls are', async () => {
  const app = await startBrokenApp();
  try {
    const base = app.client.base;
    for (let i = 0; i < 3; i++) {
      await fetch(base + '/api/docs/not-a-uuid', { headers: { 'x-probe': 'docker' } });
    }
    await fetch(base + '/healthz', { headers: { 'x-probe': 'docker' } });
    await app.anonymous.get('/api/docs/not-a-uuid'); // no header: counted and logged
    await app.client.get('/healthz'); // an operator checking health: logged, not counted
    await new Promise((resolve) => setTimeout(resolve, 150));
    const metrics = (await app.client.get('/metrics')).body;
    assert.equal(metrics.requests.total, 1, 'only the unmarked API request is counted');
    const requestLines = app.lines.map((l) => JSON.parse(l)).filter((l) => l.method);
    assert.equal(requestLines.filter((l) => l.path === '/api/docs/not-a-uuid').length, 1);
    assert.equal(requestLines.filter((l) => l.path === '/healthz').length, 1, 'the operator\'s /healthz call stays visible');
  } finally {
    app.child.kill('SIGKILL');
  }
});
