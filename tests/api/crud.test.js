const test = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const net = require('node:net');
const path = require('node:path');
const { client, api } = require('../helpers/http');

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const unknownId = '00000000-0000-4000-8000-000000000000';

async function createDoc(title = 'crud doc') {
  const res = await client.post('/api/docs', { title });
  assert.equal(res.status, 201);
  return res.body;
}

test('POST creates a document with version 1 and empty content', async () => {
  const before = Date.now();
  const doc = await createDoc('  My doc  ');
  assert.match(doc.id, uuid);
  assert.equal(doc.title, 'My doc');
  assert.equal(doc.content, '');
  assert.equal(doc.version, 1);
  assert.deepEqual(Object.keys(doc).sort(), ['content', 'createdAt', 'id', 'title', 'updatedAt', 'version']);
  assert.ok(Date.parse(doc.createdAt) >= before - 1000);
  assert.equal(doc.createdAt, doc.updatedAt);
});

test('POST rejects missing, blank and non-string titles', async () => {
  for (const body of [{}, { title: '' }, { title: '   ' }, { title: 5 }]) {
    const res = await client.post('/api/docs', body);
    assert.equal(res.status, 400);
    assert.deepEqual(res.body, { error: 'Title is required' });
  }
});

test('GET returns the full document including version', async () => {
  const doc = await createDoc();
  const res = await client.get('/api/docs/' + doc.id);
  assert.equal(res.status, 200);
  assert.deepEqual(res.body, doc);
});

test('GET list is newest-updated first and has no content or version', async () => {
  const a = await createDoc('list a');
  const b = await createDoc('list b');
  await new Promise((r) => setTimeout(r, 20));
  assert.equal((await client.put('/api/docs/' + a.id, { content: 'x', version: 1 })).status, 200);
  const res = await client.get('/api/docs');
  assert.equal(res.status, 200);
  const ids = res.body.map((d) => d.id);
  assert.ok(ids.indexOf(a.id) < ids.indexOf(b.id), 'a was updated last, so it comes first');
  const entry = res.body.find((d) => d.id === a.id);
  assert.deepEqual(Object.keys(entry).sort(), ['id', 'title', 'updatedAt']);
  const times = res.body.map((d) => d.updatedAt);
  assert.deepEqual(times, [...times].sort().reverse());
});

test('invalid id returns 400 and unknown id returns 404', async () => {
  for (const method of ['get', 'put']) {
    const bad = await client[method]('/api/docs/not-a-uuid', { content: 'x', version: 1 });
    assert.equal(bad.status, 400);
    assert.deepEqual(bad.body, { error: 'Invalid document id' });
  }
  const missing = await client.get('/api/docs/' + unknownId);
  assert.equal(missing.status, 404);
  assert.deepEqual(missing.body, { error: 'Document not found' });
  const putMissing = await client.put('/api/docs/' + unknownId, { content: 'x', version: 1 });
  assert.equal(putMissing.status, 404);
});

test('PUT updates content, bumps version, keeps title and createdAt', async () => {
  const doc = await createDoc('keep title');
  await new Promise((r) => setTimeout(r, 10));
  const res = await client.put('/api/docs/' + doc.id, { content: 'hello', version: 1 });
  assert.equal(res.status, 200);
  assert.equal(res.body.content, 'hello');
  assert.equal(res.body.version, 2);
  assert.equal(res.body.title, 'keep title');
  assert.equal(res.body.createdAt, doc.createdAt);
  assert.ok(res.body.updatedAt > doc.updatedAt);
  const again = await client.put('/api/docs/' + doc.id, { content: 'hello 2', version: 2 });
  assert.equal(again.body.version, 3);
  assert.deepEqual((await client.get('/api/docs/' + doc.id)).body, again.body);
});

test('PUT rejects a non-string content with 400', async () => {
  const doc = await createDoc();
  for (const content of [undefined, 5, null, {}]) {
    const res = await client.put('/api/docs/' + doc.id, { content, version: 1 });
    assert.equal(res.status, 400);
    assert.deepEqual(res.body, { error: 'Content must be a string' });
  }
});

test('PUT body validation happens before the existence check (400 before 404)', async () => {
  const res = await client.put('/api/docs/' + unknownId, { content: 5, version: 1 });
  assert.equal(res.status, 400);
});

test('PUT accepts empty content', async () => {
  const doc = await createDoc();
  assert.equal((await client.put('/api/docs/' + doc.id, { content: 'x', version: 1 })).status, 200);
  const res = await client.put('/api/docs/' + doc.id, { content: '', version: 2 });
  assert.equal(res.status, 200);
  assert.equal(res.body.content, '');
});

test('a database failure returns 503 and the app still starts', async () => {
  const free = await new Promise((resolve) => {
    const s = net.createServer();
    s.listen(0, () => {
      const p = s.address().port;
      s.close(() => resolve(p));
    });
  });
  const closedDbPort = await new Promise((resolve) => {
    const s = net.createServer();
    s.listen(0, () => {
      const p = s.address().port;
      s.close(() => resolve(p));
    });
  });
  const child = spawn('node', [path.join(__dirname, '..', '..', 'server.js')], {
    env: {
      ...process.env,
      PORT: String(free),
      DATABASE_URL: 'postgres://u:p@127.0.0.1:' + closedDbPort + '/none'
    },
    stdio: ['ignore', 'pipe', 'pipe']
  });
  try {
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('app did not start')), 5000);
      child.stdout.on('data', (d) => {
        if (String(d).includes('running')) {
          clearTimeout(timer);
          resolve();
        }
      });
      child.on('exit', () => reject(new Error('app exited')));
    });
    // Phase 2 (intentional regression: auth): a well-formed session cookie needs the database to be
    // checked, so every document request with one answers 503; without a cookie the answer is 401,
    // which needs no database. Validation now comes after the session check.
    const fakeSession = 'sid=' + 'f'.repeat(64);
    const broken = api('http://localhost:' + free, { cookie: fakeSession });
    const anonymous = api('http://localhost:' + free, { auth: 'none' });
    const list = await broken.get('/api/docs');
    assert.equal(list.status, 503);
    assert.deepEqual(list.body, { error: 'Storage unavailable' });
    assert.equal((await broken.get('/api/docs/' + unknownId)).status, 503);
    assert.equal((await broken.post('/api/docs', { title: 't' })).status, 503);
    assert.equal((await broken.put('/api/docs/' + unknownId, { content: 'x', version: 1 })).status, 503);
    assert.equal((await broken.get('/api/docs/not-a-uuid')).status, 503);
    // Rejecting a request without a session does not need the database.
    assert.equal((await anonymous.get('/api/docs/not-a-uuid')).status, 401);
  } finally {
    child.kill('SIGTERM');
  }
});
