// Phase 2b: doc.html with the real-time client (P2-D3b rules R1-R6, R4, P2-S3), in the fake DOM
// (tests/helpers/editor.js) but with REAL Socket.IO connections to the running stack. Two page
// instances on the same document are placed on different replicas, so every exchange crosses Redis.
// The page's own timers are fake: ed.advance(100) sends the throttled delta, ed.advance(1000) saves.
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { client, entry, rawCall } = require('../helpers/http');
const { openEditor, memoryStorage, closeEditors } = require('../helpers/editor');
const { connected, join, closeAll, sleep } = require('../helpers/realtime');

const urls = (process.env.API_URLS || entry).split(',').filter(Boolean);
const app1 = { realtime: { base: urls[0] } };
const app2 = { realtime: { base: urls[urls.length - 1] } };
const sha256 = (text) => crypto.createHash('sha256').update(text).digest('hex');

test.after(() => {
  closeEditors();
  closeAll();
});

async function newDoc(content) {
  const created = (await client.post('/api/docs', { title: 'realtime ui' })).body;
  if (content === undefined) return created;
  const saved = await client.put('/api/docs/' + created.id, { content, version: created.version });
  return saved.body;
}

async function openJoined(docId, options = {}) {
  const ed = await openEditor(docId, options);
  assert.ok(await ed.waitFor(() => ed.state().joined), 'the page joined the document room');
  await ed.waitFor(() => false, 150); // let the post-join resync (a GET) settle
  return ed;
}

const serverDoc = async (id) => (await client.get('/api/docs/' + id)).body;

test('the page hash is the same SHA-256 as the server\'s (base and saved.hash must agree)', async () => {
  const doc = await newDoc('x');
  const ed = await openEditor(doc.id);
  const samples = ['', 'a', 'hello world', 'x'.repeat(55), 'x'.repeat(56), 'x'.repeat(64), 'שלום 👋 é', 'line\n'.repeat(4000)];
  for (const text of samples) {
    assert.equal(ed.hash(text), sha256(text), JSON.stringify(text.slice(0, 20)));
  }
});

test('(a) R1: a clean peer applies a remote delta on a matching base; it adopts saved (R6) and its own next save is a 200', async () => {
  const doc = await newDoc('hello');
  const a = await openJoined(doc.id, app1);
  const b = await openJoined(doc.id, app2);
  a.type('hello world');
  a.advance(100); // the throttled delta goes out
  assert.ok(await b.waitFor(() => b.content.value === 'hello world'), 'B shows A\'s text without a reload');
  assert.equal(b.state().localDirty, false, 'a mirrored text is not B\'s own input');
  assert.equal(b.puts().length, 0, 'B does not save text it only mirrors');
  assert.equal(b.unload().prevented, false, 'B has nothing of its own to lose');

  a.advance(1000); // A saves: version 3, and the room gets saved { 3, hash }
  await a.idle();
  assert.equal(a.puts().length, 1);
  assert.ok(await b.waitFor(() => b.state().version === doc.version + 1), 'B adopted the saved version');

  b.type('hello world, from B');
  b.advance(100);
  assert.ok(await a.waitFor(() => a.content.value === 'hello world, from B'), 'A (clean after its 200) mirrors B');
  b.advance(1000);
  await b.idle();
  assert.equal(b.puts().length, 1);
  assert.deepEqual(b.puts()[0].body, { content: 'hello world, from B', version: doc.version + 1 });
  assert.equal((await serverDoc(doc.id)).content, 'hello world, from B', 'B\'s save was a 200, not a 409');
  assert.deepEqual(b.bannerKinds(), []);
});

test('(b) concurrent typing: deltas cross, both diverge, neither text is replaced; first save wins, the second gets 409 with its text kept', async () => {
  const doc = await newDoc('base');
  const storage = memoryStorage();
  const a = await openJoined(doc.id, { ...app1, storage });
  const b = await openJoined(doc.id, { ...app2, storage });
  a.type('base, A');
  b.type('base, B');
  a.advance(100);
  b.advance(100);
  assert.ok(await a.waitFor(() => a.state().diverged), 'A diverged');
  assert.ok(await b.waitFor(() => b.state().diverged), 'B diverged');
  assert.equal(a.content.value, 'base, A');
  assert.equal(b.content.value, 'base, B');
  assert.deepEqual(a.bannerKinds(), ['diverged'], 'a small, non-blocking notice');
  assert.match(a.bannerText(), /Edited in another tab; checked on save/);

  a.advance(900);
  await a.idle();
  assert.equal(a.state().diverged, false, 'A\'s own 200 ends the diverged state');
  assert.deepEqual(a.bannerKinds(), []);
  b.advance(900);
  await b.idle();
  assert.equal(b.puts().length, 1);
  assert.match(b.bannerText(), /changed by someone else/, 'R5: the Phase 1 409 banner');
  assert.equal(b.content.value, 'base, B');
  assert.equal(b.draft().content, 'base, B');
  assert.equal((await serverDoc(doc.id)).content, 'base, A', 'stored: the first save, untouched');
  assert.equal(a.content.value, 'base, A', 'A was never overwritten');
});

test('(c) R6: a saved event reaching a dirty tab before its PUT is ignored; the PUT keeps its old version and gets 409', async () => {
  const doc = await newDoc('start');
  const b = await openJoined(doc.id, app2);
  b.type('start, B');
  // Another session saves through REST (no delta reaches B): the room gets saved { v+1 }.
  const other = await client.put('/api/docs/' + doc.id, { content: 'start, other', version: doc.version });
  assert.equal(other.status, 200);
  await b.waitFor(() => false, 300);
  assert.equal(b.state().version, doc.version, 'B did not adopt the version');
  b.advance(1000);
  await b.idle();
  assert.deepEqual(b.puts()[0].body, { content: 'start, B', version: doc.version });
  assert.match(b.bannerText(), /changed by someone else/);
  assert.equal((await serverDoc(doc.id)).content, 'start, other', 'no silent overwrite');
});

test('(d) R6 and R2: a clean tab adopts saved only when the hash is in its lineage; otherwise it ignores it and resyncs at the next mismatch', async () => {
  const doc = await newDoc('x');
  const c = await openJoined(doc.id, app1);
  // Same content saved again: its hash is the hash of C's text, so C adopts the new version.
  assert.equal((await client.put('/api/docs/' + doc.id, { content: 'x', version: doc.version })).status, 200);
  assert.ok(await c.waitFor(() => c.state().version === doc.version + 1), 'adopted');
  // Different content: not in C's lineage, so ignored. C still shows "x" at its version.
  assert.equal((await client.put('/api/docs/' + doc.id, { content: 'y', version: doc.version + 1 })).status, 200);
  await c.waitFor(() => false, 300);
  assert.equal(c.state().version, doc.version + 1, 'ignored');
  assert.equal(c.content.value, 'x');
  // A delta whose base C does not have: C is clean, so it resyncs by GET.
  c.advance(1000); // past the page's limit of one resync per second (its clock is fake)
  const gets = c.gets().length;
  const peer = await connected(urls[urls.length - 1], await client.cookie());
  await join(peer, doc.id);
  peer.emit('edit', { docId: doc.id, base: sha256('y'), from: 1, to: 1, text: '!' });
  assert.ok(await c.waitFor(() => c.content.value === 'y'), 'resynced to the stored text');
  assert.equal(c.gets().length, gets + 1);
  assert.equal(c.state().version, doc.version + 2);
  assert.equal(c.state().localDirty, false);
});

test('(e) R2: a GET never replaces dirty text, neither on a mismatched delta nor on a reconnect', async () => {
  const doc = await newDoc('mine');
  const b = await openJoined(doc.id, app2);
  b.advance(1000); // past the one-resync-per-second limit, so a resync on reconnect would run at once
  b.type('mine, unsaved');
  const peer = await connected(urls[0], await client.cookie());
  await join(peer, doc.id);
  peer.emit('edit', { docId: doc.id, base: 'f'.repeat(64), from: 0, to: 0, text: 'other' });
  assert.ok(await b.waitFor(() => b.state().diverged));
  const gets = b.gets().length;
  // Reconnect while dirty: the join after reconnecting must not resync.
  b.socket().disconnect();
  b.socket().connect();
  assert.ok(await b.waitFor(() => b.state().joined), 'joined again');
  await b.waitFor(() => false, 300);
  assert.equal(b.gets().length, gets, 'no GET while dirty');
  assert.equal(b.content.value, 'mine, unsaved');
});

test('(e2) a clean tab resyncs after a reconnect (catches up on what it missed)', async () => {
  const doc = await newDoc('v1 text');
  const c = await openJoined(doc.id, app1);
  c.socket().disconnect();
  assert.equal((await client.put('/api/docs/' + doc.id, { content: 'changed while offline', version: doc.version })).status, 200);
  c.socket().connect();
  assert.ok(await c.waitFor(() => c.state().joined), 'joined again');
  c.advance(1000); // the resync limit (one per second, fake clock) has passed: the wanted resync runs
  assert.ok(await c.waitFor(() => c.content.value === 'changed while offline'));
  assert.equal(c.state().version, doc.version + 1);
});

test('(f) R4: the draft is written on every input, before any save, and removed only after a 200 of the current text', async () => {
  const doc = await newDoc('d');
  const ed = await openJoined(doc.id, app1);
  for (const text of ['d1', 'd12', 'd123']) {
    ed.type(text);
    assert.equal(ed.draft().content, text, 'draft after input ' + JSON.stringify(text));
  }
  assert.equal(ed.puts().length, 0);
  ed.holdPuts();
  ed.advance(1000); // PUT of "d123" in flight
  ed.type('d1234'); // typed after the PUT was sent
  ed.releasePuts();
  await ed.idle();
  assert.equal(ed.draft().content, 'd1234', 'the 200 was for older text: the draft stays');
  ed.advance(1000);
  await ed.idle();
  assert.equal(ed.draft(), null, 'removed after the 200 of the current text');
});

test('P2-S3: a 503 shows a quiet "retrying" status (no alert, not a logout), retries with backoff and clears on success', async () => {
  const doc = await newDoc('base');
  let failures = 2;
  const ed = await openEditor(doc.id, {
    respond: (method) => {
      if (method === 'PUT' && failures > 0) {
        failures--;
        return new Response(JSON.stringify({ error: 'Storage unavailable' }), { status: 503, headers: { 'content-type': 'application/json' } });
      }
      return undefined;
    }
  });
  ed.type('kept through the outage');
  ed.advance(1000);
  await ed.idle();
  assert.equal(ed.puts().length, 1);
  assert.deepEqual(ed.alerts, [], 'no blocking alert');
  assert.deepEqual(ed.log.navigations, [], 'not treated as a logout');
  assert.deepEqual(ed.bannerKinds(), ['retrying']);
  assert.match(ed.bannerText(), /Storage unavailable, retrying/);
  assert.equal(ed.draft().content, 'kept through the outage');
  ed.advance(1300); // first retry after about 1 s (jittered 0.8-1.2)
  await ed.idle();
  assert.equal(ed.puts().length, 2);
  ed.advance(2500); // second retry after about 2 s
  await ed.idle();
  assert.equal(ed.puts().length, 3);
  assert.deepEqual(ed.puts().map((p) => p.body.version), [doc.version, doc.version, doc.version], 'the same version every time');
  assert.deepEqual(ed.bannerKinds(), [], 'the status clears on success');
  assert.equal((await serverDoc(doc.id)).content, 'kept through the outage');
  assert.equal(ed.draft(), null);
});

test('P2-S3: a 409 during the retries goes to the normal conflict banner', async () => {
  const doc = await newDoc('base');
  let failures = 1;
  const ed = await openEditor(doc.id, {
    respond: (method) => (method === 'PUT' && failures-- > 0 ? new Response('{}', { status: 503 }) : undefined)
  });
  ed.type('mine');
  ed.advance(1000);
  await ed.idle();
  assert.equal((await client.put('/api/docs/' + doc.id, { content: 'theirs', version: doc.version })).status, 200);
  ed.advance(1300);
  await ed.idle();
  assert.deepEqual(ed.bannerKinds(), ['conflict']);
  assert.equal(ed.content.value, 'mine');
});

test('after logout the page\'s socket is closed and the page goes to login (the unsent text stays in the draft)', async () => {
  const user = await rawCall(entry, 'POST', '/api/auth/register', {
    body: { email: 'rt-' + Date.now() + '-' + process.pid + '@test.example', password: 'realtime ui password' }
  });
  const cookie = /sid=[0-9a-f]{64}/.exec(user.headers.get('set-cookie'))[0];
  const doc = (await rawCall(entry, 'POST', '/api/docs', { body: { title: 'logout ui' }, cookie })).body;
  const ed = await openJoined(doc.id, { ...app1, cookie });
  ed.type('typed before logout');
  assert.equal((await rawCall(entry, 'POST', '/api/auth/logout', { cookie, body: {} })).status, 204);
  assert.ok(await ed.waitFor(() => !ed.state().joined), 'the server closed the socket');
  ed.advance(30000); // the page's one reconnect attempt (backoff) runs: "unauthorized"
  assert.ok(await ed.waitFor(() => ed.log.navigations.length === 1), 'went to login');
  assert.match(ed.log.navigations[0], /^\/login\.html\?next=/);
  assert.equal(ed.draft().content, 'typed before logout');
  await sleep(10);
});

// ----- fixes from the independent review of 2b -----

test('review 1: an edit next to an emoji never splits it; the peer on the other replica shows exactly the same text', async () => {
  const doc = await newDoc('x😀y');
  const a = await openJoined(doc.id, app1);
  const b = await openJoined(doc.id, app2);
  for (const text of ['x😃😀y', 'x😃😀😀y', 'x😀y', 'é👍🏽 ok 😀']) {
    a.type(text);
    a.advance(100);
    assert.ok(await b.waitFor(() => b.content.value === text), 'B shows ' + JSON.stringify(text) + ', got ' + JSON.stringify(b.content.value));
  }
});

test('review 2: a new tab never offers or removes the unsaved draft of a tab that is still open', async () => {
  const doc = await newDoc('base');
  const storage = memoryStorage();
  const a = await openEditor(doc.id, { storage });
  a.type('A is still typing');
  const c = await openEditor(doc.id, { storage });
  assert.equal(c.bannerText(), '', 'not offered as "a draft from an earlier visit"');
  assert.equal(a.draft().content, 'A is still typing', 'A\'s draft is untouched');
  a.unload(); // A really leaves (pagehide): from now on its draft is a leftover
  const d = await openEditor(doc.id, { storage });
  assert.match(d.bannerText(), /unsaved draft/);
});

test('review 3: typing and undoing before the save makes the tab clean again, so it keeps receiving live edits', async () => {
  const doc = await newDoc('same');
  const a = await openJoined(doc.id, app1);
  const b = await openJoined(doc.id, app2);
  b.type('same, oops');
  b.type('same');
  b.advance(1000);
  await b.idle();
  assert.equal(b.puts().length, 0, 'nothing to save');
  assert.equal(b.state().localDirty, false);
  a.type('same, from A');
  a.advance(100);
  assert.ok(await b.waitFor(() => b.content.value === 'same, from A'), 'B applies live edits again');
  assert.equal(b.state().diverged, false);
});

test('review 7: a handshake refused for its Origin while the session is valid does not send the user to login', async () => {
  const doc = await newDoc('origin');
  const ed = await openEditor(doc.id, { realtime: { base: urls[0], origin: 'http://proxy.example' } });
  await ed.waitFor(() => false, 500);
  assert.equal(ed.state().joined, false, 'no real-time');
  assert.deepEqual(ed.log.navigations, [], 'no redirect loop to login');
  ed.type('still saves');
  ed.advance(1000);
  await ed.idle();
  assert.equal((await serverDoc(doc.id)).content, 'still saves');
});
