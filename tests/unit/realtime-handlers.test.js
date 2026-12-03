// AC3 (P3-D4): the library-free real-time handlers (src/realtime/handlers.js) on the in-memory gateway and
// storage, with no infrastructure. They keep the Phase 2 rules: the handshake order, the join acks, update
// validation and relay (never touching storage), and the session sweep.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const Y = require('yjs');
const { startApp, sha256 } = require('../fakes/test-app');

const origin = 'http://localhost:3000';
const request = (headers) => ({ headers: { host: 'localhost:3000', origin, ...headers } });

async function setup() {
  const app = await startApp();
  const alice = await app.login();
  const bob = await app.login();
  const newDoc = async (user) => {
    const doc = { id: crypto.randomUUID(), title: 't', ownerId: user.userId, now: new Date() }; // now: required since 4c
    await app.storage.documents.create(doc);
    return doc.id;
  };
  const connect = (user, headers = {}) => app.realtime.connect(request({ cookie: user.cookie, ...headers }));
  return { app, alice, bob, newDoc, connect };
}

// Counts storage calls, to prove that a path does not touch storage.
function countCalls(storage) {
  const counter = { n: 0 };
  for (const repo of [storage.sessions, storage.documents]) {
    for (const [name, fn] of Object.entries(repo)) {
      repo[name] = (...args) => {
        counter.n++;
        return fn(...args);
      };
    }
  }
  return counter;
}

test('handshake order: bad Origin or cookie -> unauthorized without storage; lookup fails -> unavailable; no live session -> unauthorized', async () => {
  const { app, alice, connect } = await setup();
  try {
    const calls = countCalls(app.storage);
    app.storage.down = true;
    assert.deepEqual(await app.realtime.connect(request({})), { rejected: 'unauthorized' }, 'no cookie');
    assert.deepEqual(await app.realtime.connect(request({ cookie: 'sid=zz' })), { rejected: 'unauthorized' }, 'malformed cookie');
    assert.deepEqual(await connect(alice, { origin: 'http://evil.example' }), { rejected: 'unauthorized' }, 'foreign Origin');
    assert.deepEqual(await connect(alice, { origin: undefined }), { rejected: 'unauthorized' }, 'no Origin');
    assert.deepEqual(await connect(alice, { origin: 'not a url' }), { rejected: 'unauthorized' }, 'bad Origin');
    assert.equal(calls.n, 0, 'none of these touched storage');
    assert.deepEqual(await connect(alice), { rejected: 'unavailable' }, 'the session lookup fails');
    assert.equal(calls.n, 1);
    assert.ok(app.lines.some((l) => l.msg === 'storage error' && l.error === 'storage is down (fault switch)'));
    assert.deepEqual(app.metrics.errorKinds(), ['storage']);
    app.storage.down = false;
    assert.deepEqual(await app.realtime.connect(request({ cookie: 'sid=' + 'b'.repeat(64) })), { rejected: 'unauthorized' }, 'unknown session');
    const client = await connect(alice);
    assert.equal(client.userId, alice.userId);
    assert.equal(client.tokenHash, sha256(alice.token));
    app.clock.advance(3600 * 1000);
    assert.deepEqual(await connect(alice), { rejected: 'unauthorized' }, 'expired session');
  } finally {
    await app.close();
  }
});

test('join acks: no ack is ignored; a bad id is not_found without storage; missing or foreign is not_found; own is ok', async () => {
  const { app, alice, bob, newDoc, connect } = await setup();
  try {
    const own = await newDoc(alice);
    const foreign = await newDoc(bob);
    const client = await connect(alice);
    const calls = countCalls(app.storage);
    app.storage.down = true;
    assert.equal(await client.join({ docId: own }, { ack: false }), undefined);
    for (const msg of [null, {}, { docId: 5 }, { docId: 'not-a-uuid' }, { docId: own + 'x' }]) {
      assert.deepEqual(await client.join(msg), { error: 'not_found' }, JSON.stringify(msg));
    }
    assert.equal(calls.n, 0, 'no storage for an ignored join or a bad id');
    app.storage.down = false;
    assert.deepEqual(await client.join({ docId: crypto.randomUUID() }), { error: 'not_found' }, 'missing');
    assert.deepEqual(await client.join({ docId: foreign }), { error: 'not_found' }, 'another user\'s document');
    assert.equal(client.docs.size, 0);
    assert.deepEqual(await client.join({ docId: own }), { ok: true });
    assert.ok(client.docs.has(own));
  } finally {
    await app.close();
  }
});

test('join after the session ended: expired or deleted -> not_found (two repository calls)', async () => {
  const { app, alice, newDoc, connect } = await setup();
  try {
    const own = await newDoc(alice);
    const client = await connect(alice);
    app.clock.advance(3600 * 1000);
    assert.deepEqual(await client.join({ docId: own }), { error: 'not_found' }, 'expired');
    const other = await app.login();
    const otherDoc = await newDoc(other);
    const c2 = await connect(other);
    await app.storage.sessions.deleteByTokenHash(sha256(other.token));
    assert.deepEqual(await c2.join({ docId: otherDoc }), { error: 'not_found' }, 'deleted (logout while Redis was down)');
  } finally {
    await app.close();
  }
});

test('join: a storage error at either call -> unavailable, logged as a storage error', async () => {
  const { app, alice, newDoc, connect } = await setup();
  try {
    const own = await newDoc(alice);
    const client = await connect(alice);
    app.storage.failNext(1); // the session lookup
    assert.deepEqual(await client.join({ docId: own }), { error: 'unavailable' });
    const realLoad = app.storage.documents.load; // 4d: the join reads with load (findOne is gone)
    app.storage.documents.load = async () => {
      throw new Error('lost the connection');
    };
    assert.deepEqual(await client.join({ docId: own }), { error: 'unavailable' }, 'the document lookup');
    app.storage.documents.load = realLoad;
    const errors = app.lines.filter((l) => l.msg === 'storage error').map((l) => l.error);
    assert.deepEqual(errors, ['injected failure (fault switch)', 'lost the connection']);
    assert.deepEqual(app.metrics.errorKinds(), ['storage', 'storage']);
    assert.equal(client.docs.size, 0);
  } finally {
    await app.close();
  }
});

// 2f-5: the `edit` relay was removed; the same rules now hold for `update` (T-U2 in collab-handlers.test.js has the rest).
const update = () => {
  const doc = new Y.Doc();
  let bytes;
  doc.on('update', (u) => { bytes = u; });
  doc.getText('t').insert(0, 'x');
  return bytes;
};
const sync = (c, docId) => c.sync({ docId, sv: Y.encodeStateVector(new Y.Doc()) });

test('update: relayed only from a joined connection, to the others in the document, never the sender; storage is never used', async () => {
  const { app, alice, newDoc, connect } = await setup();
  try {
    const docA = await newDoc(alice);
    const docB = await newDoc(alice);
    const sender = await connect(alice);
    const peer = await connect(alice);
    const elsewhere = await connect(alice);
    const outsider = await connect(alice);
    await sender.join({ docId: docA });
    await peer.join({ docId: docA });
    await elsewhere.join({ docId: docB });
    await sync(sender, docA); // the open document is loaded from storage once
    const calls = countCalls(app.storage);
    app.storage.down = true; // a database outage must not stop live editing
    assert.deepEqual(await outsider.update({ docId: docA, update: update() }), { error: 'not_found' }, 'not joined');
    assert.deepEqual(await sender.update({ docId: docA, update: update(), extra: 'dropped' }), { ok: true });
    assert.equal(peer.receivedUpdates.length, 1);
    assert.deepEqual(Object.keys(peer.receivedUpdates[0].payload).sort(), ['docId', 'update'], 'only the two fields are relayed');
    assert.deepEqual([sender.receivedUpdates.length, elsewhere.receivedUpdates.length, outsider.receivedUpdates.length], [0, 0, 0]);
    assert.equal(calls.n, 0);
  } finally {
    await app.close();
  }
});

test('update validation: a malformed update is dropped with an answer and relayed to nobody', async () => {
  const { app, alice, newDoc, connect } = await setup();
  try {
    const docId = await newDoc(alice);
    const sender = await connect(alice);
    const peer = await connect(alice);
    await sender.join({ docId });
    await peer.join({ docId });
    await sync(sender, docId);
    const bad = [null, { docId: 5, update: update() }, { docId, update: 'text' }, { docId, update: new Uint8Array([255, 255, 255]) }, { docId }];
    for (const msg of bad) {
      const answer = await sender.update(msg);
      assert.ok(answer && answer.error, JSON.stringify(msg) + ' got ' + JSON.stringify(answer));
    }
    assert.deepEqual(peer.receivedUpdates, []);
    assert.deepEqual(await sender.update({ docId, update: update() }), { ok: true });
  } finally {
    await app.close();
  }
});

test('"saved" after a PUT reaches everyone who joined the document', async () => {
  const { app, alice, newDoc, connect } = await setup();
  try {
    const docId = await newDoc(alice);
    const a = await connect(alice);
    const b = await connect(alice);
    await a.join({ docId });
    await b.join({ docId });
    const res = await app.call('PUT', '/api/docs/' + docId, {
      headers: { cookie: alice.cookie, 'Content-Type': 'application/json' },
      body: JSON.stringify({ content: 'v2', version: 1 })
    });
    assert.equal(res.status, 200);
    const saved = { event: 'saved', payload: { docId, version: 2, hash: sha256('v2') } };
    assert.deepEqual(a.received, [saved]);
    assert.deepEqual(b.received, [saved]);
  } finally {
    await app.close();
  }
});

test('sweep: one lookup, disconnects only connections whose session is gone or expired', async () => {
  const { app, alice, bob, connect } = await setup();
  try {
    const carol = await app.login({ maxAgeSeconds: 60 });
    const live = await connect(alice);
    const live2 = await connect(alice);
    const loggedOut = await connect(bob);
    const expiring = await connect(carol);
    await app.storage.sessions.deleteByTokenHash(sha256(bob.token));
    app.clock.advance(61 * 1000);
    let lookups = 0;
    const real = app.storage.sessions.liveTokenHashes;
    app.storage.sessions.liveTokenHashes = async (hashes) => {
      lookups++;
      assert.equal(hashes.length, 3, 'each session hash once');
      return real(hashes);
    };
    await app.realtimeHandlers.sweep(app.realtime);
    assert.equal(lookups, 1);
    assert.deepEqual(app.realtime.disconnectedIds.sort(), [loggedOut.id, expiring.id].sort());
    assert.ok(live.connected && live2.connected);
    assert.deepEqual(app.lines.filter((l) => l.msg === 'session sweep').map((l) => l.disconnected), [2]);
    await app.realtimeHandlers.sweep(app.realtime);
    assert.equal(app.lines.filter((l) => l.msg === 'session sweep').length, 1, 'no line when nobody is disconnected');
  } finally {
    await app.close();
  }
});

test('sweep: storage down -> nobody is disconnected; no connections -> no lookup', async () => {
  const { app, alice, bob, connect } = await setup();
  try {
    const calls = countCalls(app.storage);
    app.storage.down = true;
    await app.realtimeHandlers.sweep(app.realtime);
    assert.equal(calls.n, 0, 'no connections, no storage call');
    app.storage.down = false;
    const a = await connect(alice);
    const b = await connect(bob);
    await app.storage.sessions.deleteByTokenHash(sha256(bob.token));
    app.storage.down = true;
    await app.realtimeHandlers.sweep(app.realtime);
    assert.ok(a.connected && b.connected, 'a database outage must not end live editing');
    assert.deepEqual(app.realtime.disconnectedIds, []);
    const skipped = app.lines.find((l) => l.msg === 'session sweep skipped');
    assert.equal(skipped.error, 'storage is down (fault switch)');
    assert.deepEqual(app.metrics.errorKinds(), ['storage']);
  } finally {
    await app.close();
  }
});
