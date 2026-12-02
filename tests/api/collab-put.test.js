// 2f-4 (P2-F1 D2; AC-F4, AC-F8): PUT and restore are replace transactions on the live document, visible to connected editors;
// a stale PUT is still 409 after persists bumped `version`; deleting an open document closes it on both replicas.
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { entry, rawCall, register } = require('../helpers/http');
const { closeAll, sleep, until } = require('../helpers/realtime');
const { openClient } = require('../helpers/collab-client');

test.after(closeAll);
const urls = (process.env.API_URLS || entry).split(',').filter(Boolean);
const [app1, app2] = [urls[0], urls[urls.length - 1]];
const sha256 = (text) => crypto.createHash('sha256').update(text).digest('hex');
const call = (user, method, path, body, base = entry) => rawCall(base, method, path, { cookie: user.cookie, body });
const newDoc = async (user) => (await call(user, 'POST', '/api/docs', { title: 'collab put' })).body;

test('a PUT is visible live to a connected editor on the other replica, with saved for its text', async () => {
  const user = await register(entry);
  const doc = await newDoc(user);
  const live = await openClient(app2, user.cookie, doc.id);
  const put = await call(user, 'PUT', '/api/docs/' + doc.id, { content: 'put text', version: 1 }, app1);
  assert.equal(put.status, 200);
  assert.ok(await live.waitFor('put text'), 'the replace reached the live editor');
  assert.ok(await until(() => live.events.some((e) => e.name === 'saved' && e.msg.hash === sha256('put text')), 3000));
  live.type('!');
  assert.ok(await until(async () => (await call(user, 'GET', '/api/docs/' + doc.id)).body.content === 'put text!', 6000), 'typing continues on the replaced text');
});

test('a stale PUT is 409 with the stored version after persists bumped it', async () => {
  const user = await register(entry);
  const doc = await newDoc(user);
  const a = await openClient(app1, user.cookie, doc.id);
  a.type('typed');
  assert.ok(await until(async () => (await call(user, 'GET', '/api/docs/' + doc.id)).body.version >= 2, 6000));
  const stale = await call(user, 'PUT', '/api/docs/' + doc.id, { content: 'late', version: 1 });
  assert.equal(stale.status, 409);
  assert.ok(stale.body.currentVersion >= 2);
  assert.equal((await call(user, 'GET', '/api/docs/' + doc.id)).body.content, 'typed');
});

test('deleting an open document disconnects its sockets on both replicas', async () => {
  const user = await register(entry);
  const doc = await newDoc(user);
  const a = await openClient(app1, user.cookie, doc.id);
  const b = await openClient(app2, user.cookie, doc.id);
  a.type('about to go');
  assert.ok(await b.waitFor('about to go'));
  assert.equal((await call(user, 'DELETE', '/api/docs/' + doc.id)).status, 204);
  assert.ok(await until(() => !a.socket.connected && !b.socket.connected, 5000), 'both sockets were closed');
  assert.equal((await call(user, 'GET', '/api/docs/' + doc.id)).status, 404);
});

// P2-F1 D2 tradeoff, the other side of collab-history.test.js: a PUT that reaches the replica where the typist's last second
// is NOT open cannot flush it. The checkpoint misses it, but the text must not be lost (P1-FR3): after the next sync it is in
// the document (maybe as fragments among the replaced text) and every editor ends on the same text.
test('a PUT on the other replica does not lose the typist\'s last second: it survives in the converged document', async () => {
  const subsequence = (needle, hay) => { let i = 0; for (const ch of hay) if (ch === needle[i]) i++; return i === needle.length; };
  for (let attempt = 0; attempt < 5; attempt++) {
    const user = await register(entry);
    const doc = await newDoc(user);
    const typist = await openClient(app1, user.cookie, doc.id);
    const peer = await openClient(app2, user.cookie, doc.id);
    typist.type('good text');
    assert.ok(await until(async () => (await call(user, 'GET', '/api/docs/' + doc.id)).body.content === 'good text', 6000));
    const v0 = (await call(user, 'GET', '/api/docs/' + doc.id)).body.version;
    typist.type(' LATE');
    const put = await call(user, 'PUT', '/api/docs/' + doc.id, { content: 'bad edit', version: v0 }, app2);
    if (put.status === 409) continue; // a persist tick stored the typing first: nothing unpersisted was left to test
    assert.equal(put.status, 200, 'the PUT went through at the version before the typing: the typing was unpersisted');
    // the replace reaches app1 through Redis and the typing reaches the stored state at the next persist tick: wait for both
    const converged = await until(() => typist.value() === peer.value() && typist.value().includes('bad edit') && subsequence(' LATE', typist.value()), 8000);
    assert.ok(converged, 'both editors end on the same text');
    const text = typist.value();
    assert.ok(text.includes('bad edit'), 'the replace is there: ' + text);
    assert.ok(subsequence(' LATE', text), 'the late typing survives: ' + text);
    assert.ok(await until(async () => (await call(user, 'GET', '/api/docs/' + doc.id)).body.content === text, 8000), 'the stored document holds the same text');
    return;
  }
  assert.fail('every attempt met a persist tick first');
});
