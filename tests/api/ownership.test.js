// Phase 2 AC4 (FR2): a user cannot list, read, edit or delete another user's documents.
// Another user's document answers exactly like a nonexistent one (404), so its id is not confirmed.
const test = require('node:test');
const assert = require('node:assert/strict');
const { newUser } = require('../helpers/http');

const NOT_FOUND = { error: 'Document not found' };
const unknownId = '00000000-0000-4000-8000-000000000000';

test('B cannot see, read, edit or delete A\'s document; A\'s document is unchanged afterwards', async () => {
  const a = await newUser();
  const b = await newUser();
  const doc = (await a.client.post('/api/docs', { title: 'private to A' })).body;
  assert.equal((await a.client.put('/api/docs/' + doc.id, { content: 'secret', version: 1 })).status, 200);
  const own = (await b.client.post('/api/docs', { title: 'B\'s own' })).body;

  const list = await b.client.get('/api/docs');
  assert.equal(list.status, 200);
  assert.deepEqual(list.body.map((d) => d.id), [own.id], 'B lists only B\'s documents');

  for (const res of [
    await b.client.get('/api/docs/' + doc.id),
    await b.client.put('/api/docs/' + doc.id, { content: 'overwritten by B', version: 2 }),
    await b.client.put('/api/docs/' + doc.id, { content: 'stale version by B', version: 1 }),
    await b.client.del('/api/docs/' + doc.id)
  ]) {
    assert.equal(res.status, 404);
    assert.deepEqual(res.body, NOT_FOUND);
  }
  // Same answer as for an id that does not exist at all.
  assert.deepEqual((await b.client.get('/api/docs/' + unknownId)).body, NOT_FOUND);

  // The same holds on each replica path.
  for (const c of b.clients) {
    assert.equal((await c.get('/api/docs/' + doc.id)).status, 404, c.base);
  }

  const still = await a.client.get('/api/docs/' + doc.id);
  assert.equal(still.status, 200);
  assert.equal(still.body.content, 'secret');
  assert.equal(still.body.version, 2);
  assert.ok((await a.client.get('/api/docs')).body.some((d) => d.id === doc.id));
});

test('the owner can delete a document: 204, then 404 everywhere, and it leaves the list', async () => {
  const a = await newUser();
  const doc = (await a.client.post('/api/docs', { title: 'to delete' })).body;
  const keep = (await a.client.post('/api/docs', { title: 'to keep' })).body;
  const del = await a.client.del('/api/docs/' + doc.id);
  assert.equal(del.status, 204);
  assert.equal((await a.client.get('/api/docs/' + doc.id)).status, 404);
  assert.equal((await a.client.put('/api/docs/' + doc.id, { content: 'x', version: 1 })).status, 404);
  assert.equal((await a.client.del('/api/docs/' + doc.id)).status, 404);
  assert.deepEqual((await a.client.get('/api/docs')).body.map((d) => d.id), [keep.id]);
  assert.equal((await a.client.del('/api/docs/not-a-uuid')).status, 400);
});

test('a new user starts with an empty list; documents are created for the caller only', async () => {
  const a = await newUser();
  const b = await newUser();
  assert.deepEqual((await b.client.get('/api/docs')).body, []);
  await a.client.post('/api/docs', { title: 'only A' });
  assert.deepEqual((await b.client.get('/api/docs')).body, []);
  assert.equal((await a.client.get('/api/docs')).body.length, 1);
});
