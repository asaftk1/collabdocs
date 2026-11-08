const test = require('node:test');
const assert = require('node:assert/strict');
const { clients, client } = require('../helpers/http');

// Each parallel request goes to a different replica when several URLs are given.
const pick = (i) => clients[i % clients.length];
const main = client; // creates and reads go through the entry point (nginx)

async function createDoc() {
  const res = await main.post('/api/docs', { title: 'concurrency' });
  assert.equal(res.status, 201);
  return res.body;
}

test('two simultaneous saves with the same version: exactly one wins, one gets 409 (50 rounds)', async () => {
  for (let round = 0; round < 50; round++) {
    const doc = await createDoc();
    const [r1, r2] = await Promise.all([
      pick(round).put('/api/docs/' + doc.id, { content: 'writer A ' + round, version: 1 }),
      pick(round + 1).put('/api/docs/' + doc.id, { content: 'writer B ' + round, version: 1 })
    ]);
    const statuses = [r1.status, r2.status].sort();
    assert.deepEqual(statuses, [200, 409], 'round ' + round + ': ' + JSON.stringify(statuses));
    const winner = r1.status === 200 ? r1 : r2;
    const loser = r1.status === 200 ? r2 : r1;
    assert.deepEqual(loser.body, { error: 'Version conflict', currentVersion: 2 });
    assert.equal('content' in loser.body, false, '409 must not carry content');
    const stored = (await main.get('/api/docs/' + doc.id)).body;
    assert.equal(stored.content, winner.body.content, 'stored content is the winner\'s');
    assert.equal(stored.version, 2, 'version rose by exactly 1');
  }
});

test('many simultaneous writers on one version: exactly one succeeds, nobody is silently accepted', async () => {
  const doc = await createDoc();
  const writers = 20;
  const results = await Promise.all(
    Array.from({ length: writers }, (_, i) =>
      pick(i).put('/api/docs/' + doc.id, { content: 'writer ' + i, version: 1 })
    )
  );
  const ok = results.filter((r) => r.status === 200);
  const conflicts = results.filter((r) => r.status === 409);
  assert.equal(ok.length, 1);
  assert.equal(conflicts.length, writers - 1);
  const stored = (await main.get('/api/docs/' + doc.id)).body;
  assert.equal(stored.version, 2);
  assert.equal(stored.content, ok[0].body.content);
});

test('a stale version is rejected and the current content is untouched', async () => {
  const doc = await createDoc();
  assert.equal((await main.put('/api/docs/' + doc.id, { content: 'first', version: 1 })).status, 200);
  const stale = await main.put('/api/docs/' + doc.id, { content: 'stale write', version: 1 });
  assert.equal(stale.status, 409);
  assert.deepEqual(stale.body, { error: 'Version conflict', currentVersion: 2 });
  assert.equal((await main.get('/api/docs/' + doc.id)).body.content, 'first');
  const future = await main.put('/api/docs/' + doc.id, { content: 'future', version: 9 });
  assert.equal(future.status, 409);
  assert.equal(future.body.currentVersion, 2);
});

test('a client that re-reads the version can save again after a conflict', async () => {
  const doc = await createDoc();
  await main.put('/api/docs/' + doc.id, { content: 'other writer', version: 1 });
  const conflict = await main.put('/api/docs/' + doc.id, { content: 'mine', version: 1 });
  assert.equal(conflict.status, 409);
  const retry = await main.put('/api/docs/' + doc.id, { content: 'mine', version: conflict.body.currentVersion });
  assert.equal(retry.status, 200);
  assert.equal(retry.body.version, 3);
});

test('PUT without a valid version is rejected with 400 and changes nothing', async () => {
  const doc = await createDoc();
  const missing = await main.put('/api/docs/' + doc.id, { content: 'x' });
  assert.equal(missing.status, 400);
  assert.deepEqual(missing.body, { error: 'Version is required' });
  const nullVersion = await main.put('/api/docs/' + doc.id, { content: 'x', version: null });
  assert.deepEqual(nullVersion.body, { error: 'Version is required' });
  for (const version of ['1', 0, -1, 1.5, true, [], {}, 2147483648]) {
    const res = await main.put('/api/docs/' + doc.id, { content: 'x', version });
    assert.equal(res.status, 400, 'version ' + JSON.stringify(version));
    assert.deepEqual(res.body, { error: 'Version must be a positive integer' });
  }
  const stored = (await main.get('/api/docs/' + doc.id)).body;
  assert.equal(stored.content, '');
  assert.equal(stored.version, 1);
});
