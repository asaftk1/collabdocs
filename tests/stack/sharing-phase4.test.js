// Phase 4c (P4-D7c 7c-5, 7c-9): the share rate limit in nginx, and the two Phase 4 metrics on
// /metrics/prometheus (internal only, so read inside the app container). The /metrics JSON is unchanged
// (pinned by the frozen tests/api/observability.test.js).
const test = require('node:test');
const assert = require('node:assert/strict');
const { compose, up, baseUrl } = require('../helpers/compose');
const { rawCall, register } = require('../helpers/http');

async function prometheus(app) {
  const { stdout } = await compose(['exec', '-T', app, 'node', '-e',
    "fetch('http://127.0.0.1:3000/metrics/prometheus').then((r) => r.text()).then((t) => process.stdout.write(t))"]);
  return stdout;
}
const conflicts = (text, shared) => Number((new RegExp('^doc_save_conflicts_total\\{shared="' + shared + '"\\} (\\d+)$', 'm').exec(text) || [])[1]);

test('7c-5: PUT .../access is limited per session (burst 10, then 429 with the JSON body); another session is not affected', async () => {
  await up();
  const [owner, other] = await Promise.all([register(baseUrl), register(baseUrl)]);
  const doc = (await rawCall(baseUrl, 'POST', '/api/docs', { body: { title: 'limited' }, cookie: owner.cookie })).body;
  const share = (user, base = baseUrl) =>
    rawCall(base, 'PUT', `/api/docs/${doc.id}/access`, { body: { email: 'nobody@example.test', level: 'viewer' }, cookie: user.cookie });
  const statuses = [];
  for (let i = 0; i < 14; i++) statuses.push((await share(owner)).status);
  assert.ok(statuses.slice(0, 10).every((s) => s === 400), 'the burst passes to the app: ' + statuses);
  assert.ok(statuses.includes(429), 'then 429: ' + statuses);
  const limited = await share(owner, baseUrl + '/_replica/app2');
  assert.deepEqual([limited.status, limited.body], [429, { error: 'Too many requests' }], 'the per-replica path shares the limit');
  assert.equal((await rawCall(baseUrl, 'GET', `/api/docs/${doc.id}/access`, { cookie: owner.cookie })).status, 200, 'reading access is not limited');
  for (let i = 0; i < 3; i++) {
    assert.equal((await rawCall(baseUrl, 'DELETE', `/api/docs/${doc.id}/access/${owner.id}`, { cookie: owner.cookie })).status, 400, 'removing access is not limited');
  }
  assert.equal((await share(other)).status, 404, 'another session has its own budget (and is not a member)');
});

test('7c-9: doc_save_conflicts_total{shared} counts PUT 409s; db_pool_waiting and the counter are on /metrics/prometheus', async () => {
  await up();
  const [owner, friend] = await Promise.all([register(baseUrl), register(baseUrl)]);
  const app1 = baseUrl + '/_replica/app1';
  const shared = (await rawCall(app1, 'POST', '/api/docs', { body: { title: 'shared' }, cookie: owner.cookie })).body;
  const alone = (await rawCall(app1, 'POST', '/api/docs', { body: { title: 'alone' }, cookie: owner.cookie })).body;
  await rawCall(app1, 'PUT', `/api/docs/${shared.id}/access`, { body: { email: friend.email, level: 'editor' }, cookie: owner.cookie });
  const before = await prometheus('app1');
  assert.match(before, /^# TYPE doc_save_conflicts_total counter$/m);
  assert.match(before, /^db_pool_waiting \d+$/m);
  for (const [doc, user] of [[shared, friend], [shared, owner], [alone, owner]]) {
    const res = await rawCall(app1, 'PUT', `/api/docs/${doc.id}`, { body: { content: 'x', version: 9 }, cookie: user.cookie });
    assert.equal(res.status, 409);
  }
  const after = await prometheus('app1');
  assert.equal(conflicts(after, 'true') - conflicts(before, 'true'), 2);
  assert.equal(conflicts(after, 'false') - conflicts(before, 'false'), 1);
  // The /metrics JSON stays as it was: the frozen tests/api/observability.test.js pins its exact keys.
});
