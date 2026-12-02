// 2f-4 (P2-F1, P2-F3): the collaborative path on the real stack with the faults it must survive.
//   T-S2 persist with compare-and-set across two replicas under contention (nothing typed is lost)
//   T-S4 a restore made on one replica reaches an editor on the other
//   T-S5 a gap left by a Redis outage is repaired by the persist tick (D1)
//   T-S6 a persist survives a database blip with no loss
//   T-S7 edit, SIGTERM, restart: the text is present (the flush, AC-F18)
//   T-S8 an old-code write to `content` alone: the stale ydoc is rebuilt, content wins, generation moves, connected clients reset
// Stack test files run one at a time; every test restores what it broke.
const test = require('node:test');
const assert = require('node:assert/strict');
const { compose, up, baseUrl } = require('../helpers/compose');
const { register, rawCall } = require('../helpers/http');
const { closeAll, sleep, until } = require('../helpers/realtime');
const { openClient } = require('../helpers/collab-client');

const app1 = baseUrl + '/_replica/app1';
const app2 = baseUrl + '/_replica/app2';
const call = (user, method, path, body, base = baseUrl) => rawCall(base, method, path, { cookie: user.cookie, body });
const newDoc = async (user, title = 'collab stack') => (await call(user, 'POST', '/api/docs', { title })).body;
const stored = async (user, id) => (await call(user, 'GET', '/api/docs/' + id)).body;
const psql = (sql) => compose(['exec', '-T', 'db', 'sh', '-c', `echo ${Buffer.from(sql).toString('base64')} | base64 -d | psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -v ON_ERROR_STOP=1 -At`]);

test.after(async () => {
  closeAll();
  await compose(['unpause', 'db']).catch(() => {});
  await compose(['start', 'redis', 'db', 'app1', 'app2']).catch(() => {});
});

test('T-S2: both replicas persist the same document under contention; the end text is identical, stored, and holds every typed marker once', { timeout: 3 * 60 * 1000 }, async () => {
  await up();
  const user = await register(baseUrl);
  const doc = await newDoc(user);
  const a = await openClient(app1, user.cookie, doc.id);
  const b = await openClient(app2, user.cookie, doc.id);
  const typing = (c, name, atStart) => (async () => {
    for (let i = 0; i < 60; i++) {
      c.type(`[${name}${i}]`, atStart ? 0 : c.text.length);
      await sleep(50);
    }
  })();
  await Promise.all([typing(a, 'a', true), typing(b, 'b', false)]);
  const markers = [...Array(60).keys()].flatMap((i) => [`[a${i}]`, `[b${i}]`]);
  assert.ok(await until(() => markers.every((m) => a.value().includes(m)) && a.value() === b.value(), 15000), 'both clients converged on everything');
  assert.ok(await until(async () => (await stored(user, doc.id)).content === a.value(), 15000), 'the stored text is the converged text');
  for (const m of markers) assert.equal(a.value().split(m).length - 1, 1, m + ' appears once');
});

test('T-S4: a restore made through app1 reaches an editor on app2, with saved restored: true', { timeout: 4 * 60 * 1000 }, async () => {
  await up();
  const [owner, editor] = await Promise.all([register(baseUrl), register(baseUrl)]);
  const doc = await newDoc(owner);
  const d = '/api/docs/' + doc.id;
  assert.equal((await call(owner, 'PUT', d + '/access', { email: editor.email, level: 'editor' })).status, 200);
  const a = await openClient(app1, owner.cookie, doc.id);
  const b = await openClient(app2, editor.cookie, doc.id);
  a.type('good text');
  assert.ok(await until(async () => (await stored(owner, doc.id)).content === 'good text', 8000));
  await sleep(61 * 1000); // the checkpoint of a change of saver needs a minute
  const v = (await stored(owner, doc.id)).version;
  assert.equal((await call(editor, 'PUT', d, { content: 'bad edit', version: v }, app1)).status, 200);
  assert.ok(await b.waitFor('bad edit'));
  const restored = await call(editor, 'POST', d + '/revisions/1/restore', { version: (await stored(owner, doc.id)).version }, app1);
  assert.equal(restored.status, 200, JSON.stringify(restored.body));
  assert.ok(await b.waitFor('good text'), 'the editor on app2 sees the restore');
  assert.ok(await until(() => b.events.some((e) => e.name === 'saved' && e.msg.restored === true), 3000));
});

test('T-S5: typing during a Redis outage reaches the other replica through the persist tick (the relay is down)', { timeout: 3 * 60 * 1000 }, async () => {
  await up();
  const user = await register(baseUrl);
  const doc = await newDoc(user);
  const a = await openClient(app1, user.cookie, doc.id);
  const b = await openClient(app2, user.cookie, doc.id);
  a.type('before ');
  assert.ok(await b.waitFor('before '));
  try {
    await compose(['stop', 'redis']);
    await sleep(500);
    a.type('during the outage');
    // The relay is down, so the only path to app2 is storage: app1's persist, then app2's tick merging it (D1), about a second.
    assert.ok(await b.waitFor('before during the outage', 15000), 'the persist and merge repaired the gap while Redis was down');
  } finally {
    await compose(['start', 'redis']);
  }
  assert.equal((await stored(user, doc.id)).content, 'before during the outage');
});

test('T-S6: a persist survives a database blip: typing during the pause is stored once the database is back', { timeout: 3 * 60 * 1000 }, async () => {
  await up();
  const user = await register(baseUrl);
  const doc = await newDoc(user);
  const a = await openClient(app1, user.cookie, doc.id);
  a.type('one ');
  assert.ok(await until(async () => (await stored(user, doc.id)).content === 'one ', 8000));
  try {
    await compose(['pause', 'db']);
    a.type('two ');
    await sleep(3000); // several persist ticks fail or hang meanwhile
    a.type('three');
    assert.ok(await until(() => a.acks.length === 3 && a.acks.every((x) => x.ok), 3000), 'updates are still acknowledged with the database down');
  } finally {
    await compose(['unpause', 'db']);
  }
  assert.ok(await until(async () => (await stored(user, doc.id)).content === 'one two three', 30000), 'everything typed is stored after the blip');
});

test('T-S7: text typed just before SIGTERM is stored by the shutdown flush', { timeout: 3 * 60 * 1000 }, async () => {
  await up();
  const user = await register(baseUrl);
  const doc = await newDoc(user);
  const a = await openClient(app1, user.cookie, doc.id);
  a.type('stored by the flush');
  assert.ok(await until(() => a.acks.length === 1, 2000));
  await compose(['stop', '-t', '15', 'app1']); // SIGTERM, then the flush, then exit
  a.close();
  await up();
  assert.equal((await stored(user, doc.id)).content, 'stored by the flush');
  const fresh = await openClient(app1, user.cookie, doc.id);
  assert.equal(fresh.value(), 'stored by the flush', 'and the restarted replica opens it');
});

test('T-S8: a content-only write by old code makes the ydoc stale: the next open rebuilds from content (generation moves) and connected clients reset', { timeout: 3 * 60 * 1000 }, async () => {
  await up();
  const user = await register(baseUrl);
  const doc = await newDoc(user);
  const a = await openClient(app1, user.cookie, doc.id);
  a.type('older text');
  assert.ok(await until(async () => (await stored(user, doc.id)).content === 'older text', 8000));
  const first = a.syncAck.generation;
  await psql(`UPDATE documents SET content = 'newer text' WHERE id = '${doc.id}'`); // what old code does: content only, ydoc untouched
  const b = await openClient(app2, user.cookie, doc.id);
  assert.equal(b.value(), 'newer text', 'content wins');
  assert.ok(b.syncAck.generation > first, 'the rebuild moved the generation: ' + first + ' -> ' + b.syncAck.generation);
  assert.ok(await until(() => a.events.some((e) => e.name === 'reset'), 6000), 'the client on the other replica is told to reset');
  assert.equal((await stored(user, doc.id)).content, 'newer text');
});
