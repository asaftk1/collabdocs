// 2f-4 (P2-F1 c; AC-F1, F2, F5, F6, F13, F17): the Yjs sync and update path on the real stack, through nginx and on each replica.
// T-A5 latency (NFR2, p95 < 500 ms as before) and refused updates, T-A6 only a joined socket, the Viewer drop, the size limit,
// a document with no ydoc, and a legacy document opened by both replicas at once.
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { entry, rawCall, register } = require('../helpers/http');
const { connected, join, closeAll, sleep, until, p95 } = require('../helpers/realtime');
const { compose } = require('../helpers/compose');
const { openClient, Y } = require('../helpers/collab-client');

test.after(closeAll);
const urls = (process.env.API_URLS || entry).split(',').filter(Boolean);
const [app1, app2] = [urls[0], urls[urls.length - 1]];
const newDoc = async (user, title = 'collab') => (await rawCall(entry, 'POST', '/api/docs', { body: { title }, cookie: user.cookie })).body;
const get = async (user, id) => (await rawCall(entry, 'GET', '/api/docs/' + id, { cookie: user.cookie })).body;
const updateOf = (text) => { const d = new Y.Doc(); d.getText('t').insert(0, text); return Y.encodeStateAsUpdate(d); };

test('T-A5: 100 updates at the 100 ms cadence reach peers on the other replica and through nginx with p95 < 500 ms; the sender is not echoed', async () => {
  const user = await register(entry);
  const doc = await newDoc(user);
  const sender = await openClient(app1, user.cookie, doc.id);
  const crossPeer = await openClient(app2, user.cookie, doc.id);
  const nginxPeer = await openClient(entry, user.cookie, doc.id);
  // The arrival time of update i is when the peer's text first reaches the length after edit i (persist diffs only repeat known ops).
  const sentAt = [];
  const lengths = [];
  const arrivals = { crossPeer: [], nginxPeer: [] };
  for (const [name, peer] of [['crossPeer', crossPeer], ['nginxPeer', nginxPeer]]) {
    peer.doc.on('update', () => {
      const now = performance.now();
      while (arrivals[name].length < lengths.length && peer.text.length >= lengths[arrivals[name].length]) arrivals[name].push(now);
    });
  }
  let total = 0;
  for (let i = 0; i < 100; i++) {
    const add = 'edit ' + i + '\n';
    total += add.length;
    lengths.push(total);
    sentAt.push(performance.now());
    sender.type(add);
    await sleep(100);
  }
  assert.ok(await until(() => arrivals.crossPeer.length === 100 && arrivals.nginxPeer.length === 100, 8000), 'all 100 updates arrived');
  for (const name of ['crossPeer', 'nginxPeer']) {
    const value = p95(arrivals[name].map((at, i) => at - sentAt[i]));
    console.log('NFR2 collab ' + name + ': p95 ' + value.toFixed(1) + ' ms');
    assert.ok(value < 500, name + ' p95 ' + value + ' ms');
  }
  assert.ok(sender.acks.every((a) => a.ok === true) && sender.acks.length >= 100, 'every update was acknowledged');
  assert.equal(crossPeer.value(), sender.value());
});

test('T-A5: malformed and oversized updates are refused, and nobody else is affected', async () => {
  const user = await register(entry);
  const doc = await newDoc(user);
  const a = await openClient(app1, user.cookie, doc.id);
  const b = await openClient(app2, user.cookie, doc.id);
  a.type('before');
  assert.ok(await b.waitFor('before'));
  assert.deepEqual(await a.emitRaw(new Uint8Array([1, 2, 3, 4, 5])), { error: 'malformed' });
  assert.deepEqual(await a.emitRaw(new Uint8Array(262145)), { error: 'too_large' });
  assert.deepEqual(await a.emitRaw(new Uint8Array(0)), { error: 'malformed' });
  await sleep(300);
  assert.equal(b.value(), 'before', 'the peer saw nothing of it');
  a.type(' after');
  assert.ok(await b.waitFor('before after'), 'the same socket still works');
});

test('T-A6: an update is accepted only from a socket that joined the document', async () => {
  const user = await register(entry);
  const [x, y] = [await newDoc(user, 'X'), await newDoc(user, 'Y')];
  const watcher = await openClient(app2, user.cookie, x.id);
  const stranger = await connected(app1, user.cookie, { origin: new URL(app1).origin }); // never joined anything
  const ack = (s, docId) => s.timeout(5000).emitWithAck('update', { docId, update: updateOf('intruder') });
  assert.deepEqual(await ack(stranger, x.id), { error: 'not_found' });
  const other = await connected(app1, user.cookie, { origin: new URL(app1).origin });
  assert.deepEqual(await join(other, y.id), { ok: true });
  assert.deepEqual(await ack(other, x.id), { error: 'not_found' }, 'joined to Y, not to X');
  assert.deepEqual(await stranger.timeout(5000).emitWithAck('sync', { docId: x.id, sv: new Uint8Array([0]) }), { error: 'not_found' }, 'sync needs a join too');
  await sleep(300);
  assert.equal(watcher.value(), '');
});

test('a Viewer receives the text but its updates are refused (forbidden) and never reach anyone or the stored text', async () => {
  const [owner, viewer] = await Promise.all([register(entry), register(entry)]);
  const doc = await newDoc(owner);
  assert.equal((await rawCall(entry, 'PUT', `/api/docs/${doc.id}/access`, { body: { email: viewer.email, level: 'viewer' }, cookie: owner.cookie })).status, 200);
  const o = await openClient(app1, owner.cookie, doc.id);
  const v = await openClient(app2, viewer.cookie, doc.id);
  o.type('owner text');
  assert.ok(await v.waitFor('owner text'), 'a Viewer still receives the text');
  v.type(' VIEWER');
  await sleep(2500);
  assert.deepEqual(v.acks.at(-1), { error: 'forbidden' });
  assert.equal(o.value(), 'owner text');
  assert.equal((await get(owner, doc.id)).content, 'owner text', 'the stored text has nothing of it');
});

test('an update that would push the text over 102,400 bytes is refused and the text is unchanged', async () => {
  const user = await register(entry);
  const doc = await newDoc(user);
  const a = await openClient(app1, user.cookie, doc.id);
  a.type('a'.repeat(102400));
  assert.ok(await until(() => a.acks.length === 1, 5000));
  assert.deepEqual(a.acks[0], { ok: true }, 'exactly the limit is accepted');
  a.type('x'); // one more byte
  assert.ok(await until(() => a.acks.length === 2, 5000));
  assert.deepEqual(a.acks[1], { error: 'too_large' });
  assert.ok(await until(async () => (await get(user, doc.id)).content.length === 102400, 6000), 'stored without the refused character');
  const fresh = await openClient(app2, user.cookie, doc.id); // the other replica learns the text at the persist (D1)
  assert.equal(fresh.value().length, 102400, 'a new client gets the text without the refused character');
});

test('a document with no ydoc opens (rebuilt, generation 0 -> 1), is editable and its typing is stored', async () => {
  const user = await register(entry);
  const doc = await newDoc(user);
  const a = await openClient(app1, user.cookie, doc.id);
  assert.equal(a.syncAck.generation, 1, 'the open-time rebuild bumped the generation');
  a.type('first words');
  assert.ok(await until(async () => (await get(user, doc.id)).content === 'first words', 6000), 'persisted within the debounce');
  assert.ok((await get(user, doc.id)).version >= 2);
});

test('two replicas opening a legacy document (text, no ydoc) at the same moment end with its text once', async () => {
  const user = await register(entry);
  const doc = await newDoc(user);
  const sql = `UPDATE documents SET content = 'legacy text', ydoc = NULL WHERE id = '${doc.id}'`;
  await compose(['exec', '-T', 'db', 'sh', '-c', `echo ${Buffer.from(sql).toString('base64')} | base64 -d | psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -v ON_ERROR_STOP=1 -At`]);
  const [a, b] = await Promise.all([openClient(app1, user.cookie, doc.id), openClient(app2, user.cookie, doc.id)]);
  assert.equal(a.value(), 'legacy text');
  assert.equal(b.value(), 'legacy text');
  a.type('!');
  assert.ok(await b.waitFor('legacy text!'));
  await sleep(2500);
  const later = await openClient(entry, user.cookie, doc.id);
  assert.equal(later.value(), 'legacy text!', 'one lineage: the text exists once after the persist and a later open');
  assert.equal((await get(user, doc.id)).content, 'legacy text!');
});

test('the old edit event still works next to update (alias until the 2f-5 client)', async () => {
  const user = await register(entry);
  const doc = await newDoc(user);
  const [s1, s2] = [await connected(app1, user.cookie, { origin: new URL(app1).origin }), await connected(app2, user.cookie, { origin: new URL(app2).origin })];
  assert.deepEqual(await join(s1, doc.id), { ok: true });
  assert.deepEqual(await join(s2, doc.id), { ok: true });
  const got = [];
  s2.on('edit', (m) => got.push(m));
  const base = crypto.createHash('sha256').update('').digest('hex');
  s1.emit('edit', { docId: doc.id, base, from: 0, to: 0, text: 'old way' });
  assert.ok(await until(() => got.length === 1, 3000));
  assert.deepEqual(got[0], { docId: doc.id, base, from: 0, to: 0, text: 'old way' });
});
