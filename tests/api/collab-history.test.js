// 2f-4 (P2-F1 D2; AC-F4, AC-F8): a PUT or a restore after LIVE, possibly unpersisted typing keeps that text in history
// (a checkpoint, then before_restore), and the restore is visible live. Slow on purpose: a checkpoint by a change of saver
// needs a minute (P4-D4), so the tests share one document and run in order.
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
const shared = {};

test('a PUT after live typing keeps that text in a checkpoint revision', { timeout: 4 * 60 * 1000 }, async () => {
  const [owner, editor] = await Promise.all([register(entry), register(entry)]);
  const doc = (await call(owner, 'POST', '/api/docs', { title: 'history' })).body;
  const d = '/api/docs/' + doc.id;
  assert.equal((await call(owner, 'PUT', d + '/access', { email: editor.email, level: 'editor' })).status, 200);
  const a = await openClient(app1, owner.cookie, doc.id);
  a.type('good text');
  assert.ok(await until(async () => (await call(owner, 'GET', d)).body.content === 'good text', 6000));
  await sleep(61 * 1000); // past the 1-minute floor of the change-of-saver checkpoint
  // Type and PUT back to back; if a persist tick lands in between the PUT is 409 and it is retried (the marker is then stored,
  // which is still a valid history assertion, but the flush path is what a clean attempt exercises).
  let put;
  let live = 'good text';
  for (let attempt = 0; attempt < 6; attempt++) {
    const marker = ' LIVE' + attempt;
    a.type(marker);
    live += marker;
    await until(() => a.acks.length >= attempt + 2, 2000);
    const version = (await call(owner, 'GET', d)).body.version;
    // To app1, where the typist's document is open: typing is on one replica for up to the 1 s persist window, and a PUT that
    // reaches the other replica (as nginx's balancing sometimes does) cannot see it (P2-F1: the known window).
    put = await call(editor, 'PUT', d, { content: 'bad edit', version }, app1);
    if (put.status === 200) break;
  }
  assert.equal(put.status, 200, 'the PUT went through');
  const list = (await call(owner, 'GET', d + '/revisions')).body;
  assert.equal(list.length, 1);
  assert.equal(list[0].kind, 'checkpoint');
  assert.equal((await call(owner, 'GET', d + '/revisions/1')).body.content, live, 'the checkpoint holds the live text, typing included');
  assert.ok(await a.waitFor('bad edit'), 'the replace is live for the typist');
  Object.assign(shared, { owner, editor, doc, d, a, live });
});

test('a restore after live typing has that text in before_restore, and every editor sees the restored text with the banner event', { timeout: 2 * 60 * 1000 }, async () => {
  const { owner, editor, doc, d, a, live } = shared;
  assert.ok(doc, 'the first test ran');
  const b = await openClient(app2, owner.cookie, doc.id);
  a.type(' EXTRA');
  assert.ok(await b.waitFor('bad edit EXTRA'));
  // Restore right after the typing. If a persist tick lands between reading the version and the restore, the restore is a
  // correct 409 and is retried with the new version; EXTRA is then already persisted, so the retried run no longer proves
  // that UNPERSISTED typing reaches before_restore. That claim is proved deterministically by the unit test
  // "U13: a restore after live typing records the live text as before_restore" (tests/unit/collab-usecases.test.js); this test
  // proves the same on the real stack, and the path taken is printed.
  let restored;
  for (let attempt = 0; attempt < 6; attempt++) {
    const version = (await call(owner, 'GET', d)).body.version;
    restored = await call(editor, 'POST', d + '/revisions/1/restore', { version }, app1);
    if (restored.status === 200) {
      console.log('restore after live typing: ' + (attempt === 0 ? 'first attempt (the typing was unpersisted)' : 'retried after a persist tick (' + attempt + ' conflict(s))'));
      break;
    }
    assert.equal(restored.status, 409, JSON.stringify(restored.body));
  }
  assert.equal(restored.status, 200, JSON.stringify(restored.body));
  assert.ok(await a.waitFor(live) && await b.waitFor(live), 'both replicas show the restored text');
  assert.ok(await until(() => b.events.some((e) => e.name === 'saved' && e.msg.restored === true && e.msg.hash === sha256(live)), 3000));
  const kinds = (await call(owner, 'GET', d + '/revisions')).body.map((r) => r.kind);
  assert.ok(kinds.includes('before_restore') && kinds.includes('restore'), kinds.join());
  const before = (await call(owner, 'GET', d + '/revisions')).body.find((r) => r.kind === 'before_restore');
  const content = (await call(owner, 'GET', d + '/revisions/' + before.number)).body.content;
  assert.equal(content.includes('EXTRA'), true, 'the unpersisted live typing is in before_restore');
});
