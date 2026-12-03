// 2f-6 fix: concurrent PUTs and restores on one document never answer 503. Before the fix two of them interleaving on one
// replica closed the open document under each other ("collab: document is not open" -> 503), where the contract says a
// stale write gets 409 (D2b, AC-F4). Many rounds, half the writers on each replica (both replicas race on the same row).
const test = require('node:test');
const assert = require('node:assert/strict');
const { clients, client, entry, rawCall, register } = require('../helpers/http');

const pick = (i) => clients[i % clients.length];
const urls = (process.env.API_URLS || entry).split(',').filter(Boolean);
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

test('20 concurrent PUTs on one version, 40 rounds: exactly one 200, the rest 409, and not one 503', { timeout: 3 * 60 * 1000 }, async () => {
  const tally = {};
  for (let round = 0; round < 40; round++) {
    const doc = (await client.post('/api/docs', { title: 'serialize' })).body;
    const results = await Promise.all(Array.from({ length: 20 }, (_, i) => pick(i).put('/api/docs/' + doc.id, { content: 'writer ' + i, version: 1 })));
    for (const r of results) tally[r.status] = (tally[r.status] || 0) + 1;
    const ok = results.filter((r) => r.status === 200);
    assert.equal(results.filter((r) => r.status === 503).length, 0, 'round ' + round + ': ' + JSON.stringify(results.map((r) => r.status)));
    assert.equal(ok.length, 1, 'round ' + round + ': ' + JSON.stringify(results.map((r) => r.status)));
    assert.equal((await client.get('/api/docs/' + doc.id)).body.content, ok[0].body.content);
  }
  assert.deepEqual(tally, { 200: 40, 409: 40 * 19 });
});

test('concurrent restores of one version: exactly one 200, the rest 409, not one 503 (waits about a minute for a revision to exist)', { timeout: 4 * 60 * 1000 }, async () => {
  const [owner, editor] = await Promise.all([register(entry), register(entry)]);
  const call = (user, method, path, body) => rawCall(entry, method, path, { cookie: user.cookie, body });
  const doc = (await call(owner, 'POST', '/api/docs', { title: 'restore race' })).body;
  const d = '/api/docs/' + doc.id;
  await call(owner, 'PUT', d + '/access', { email: editor.email, level: 'editor' });
  assert.equal((await call(owner, 'PUT', d, { content: 'good text', version: 1 })).status, 200);
  await sleep(61 * 1000); // the change-of-saver checkpoint has a 1-minute floor (P4-D4 2b)
  assert.equal((await call(editor, 'PUT', d, { content: 'bad edit', version: 2 })).status, 200);
  assert.equal((await call(owner, 'GET', d + '/revisions')).body.length, 1);
  const results = await Promise.all(Array.from({ length: 12 }, (_, i) => rawCall(urls[i % urls.length], 'POST', d + '/revisions/1/restore', { cookie: (i % 2 ? owner : editor).cookie, body: { version: 3 } })));
  const statuses = results.map((r) => r.status);
  assert.equal(statuses.filter((s) => s === 503).length, 0, JSON.stringify(statuses));
  assert.equal(statuses.filter((s) => s === 200).length, 1, JSON.stringify(statuses));
  assert.equal(statuses.filter((s) => s === 409).length, 11, JSON.stringify(statuses));
  assert.equal((await call(owner, 'GET', d)).body.content, 'good text');
});
