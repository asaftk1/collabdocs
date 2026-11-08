// AC2 (FR2): state survives recreation of the runtime.
const test = require('node:test');
const assert = require('node:assert/strict');
const { compose, up, baseUrl } = require('../helpers/compose');
const { api } = require('../helpers/http');

const client = api(baseUrl);

async function createDocs() {
  const docs = [];
  for (let i = 0; i < 3; i++) {
    const created = await client.post('/api/docs', { title: 'persist ' + i });
    assert.equal(created.status, 201);
    const saved = await client.put('/api/docs/' + created.body.id, {
      content: 'content ' + i + ' — with unicode שלום',
      version: 1
    });
    assert.equal(saved.status, 200);
    docs.push(saved.body);
  }
  return docs;
}

async function assertSame(docs) {
  for (const doc of docs) {
    const res = await client.get('/api/docs/' + doc.id);
    assert.equal(res.status, 200, 'document ' + doc.id + ' is still there');
    assert.deepEqual(res.body, doc);
  }
  const list = (await client.get('/api/docs')).body.map((d) => d.id);
  for (const doc of docs) {
    assert.ok(list.includes(doc.id), 'listed: ' + doc.id);
  }
}

test('documents survive `docker compose down` and `up` (whole stack recreated)', async () => {
  await up();
  const docs = await createDocs();
  await compose(['down']); // no -v: the named volume stays
  await up();
  await assertSame(docs);
});

test('documents survive removing and recreating only the database container', async () => {
  await up();
  const docs = await createDocs();
  await compose(['rm', '-sf', 'db']);
  await up();
  await assertSame(docs);
});

test('a recreated stack can keep editing: versions continue from the stored value', async () => {
  await up();
  const created = (await client.post('/api/docs', { title: 'continue' })).body;
  const v2 = (await client.put('/api/docs/' + created.id, { content: 'a', version: 1 })).body;
  assert.equal(v2.version, 2);
  await compose(['down']);
  await up();
  const v3 = await client.put('/api/docs/' + created.id, { content: 'b', version: 2 });
  assert.equal(v3.status, 200);
  assert.equal(v3.body.version, 3);
  const stale = await client.put('/api/docs/' + created.id, { content: 'c', version: 2 });
  assert.equal(stale.status, 409);
});
