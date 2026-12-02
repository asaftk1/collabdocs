// T-U3 (2f-3, P2-F1 a, c, D3, P2-F3): the contract of CollabEngine (src/infrastructure/ports/collab.js) on the
// Yjs adapter. Real yjs documents play the clients. No I/O.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const Y = require('yjs');
const { createYjsEngine, assertCollabEngine } = require('../../src/infrastructure/adapters/yjs');

const bytes = (s) => Buffer.byteLength(s, 'utf8');
const openWith = (engine, id, text, generation = 0) => {
  const ydoc = engine.seed(text, generation);
  assert.deepEqual(engine.open(id, { ydoc, content: text, generation }), { status: 'ready' });
};
// A client: a Y.Doc whose local edits are collected as updates.
function client(initial) {
  const doc = new Y.Doc();
  const sent = [];
  if (initial) Y.applyUpdate(doc, initial);
  doc.on('update', (u, origin) => { if (origin !== 'remote') sent.push(u); });
  return { doc, text: doc.getText('t'), sent };
}

test('seed: same text and generation give identical bytes; another generation gives a different lineage', () => {
  const e = createYjsEngine();
  assert.deepEqual(e.seed('héllo wörld', 3), createYjsEngine().seed('héllo wörld', 3));
  assert.notDeepEqual(e.seed('héllo', 3), e.seed('héllo', 4));
  const a = new Y.Doc(); Y.applyUpdate(a, e.seed('hi', 0));
  const b = new Y.Doc(); Y.applyUpdate(b, e.seed('hi', 1));
  Y.applyUpdate(a, Y.encodeStateAsUpdate(b));
  assert.equal(a.getText('t').toString(), 'hihi', 'two lineages do not merge into one (hence the generation)');
  const same = new Y.Doc(); Y.applyUpdate(same, e.seed('hi', 0)); Y.applyUpdate(same, e.seed('hi', 0));
  assert.equal(same.getText('t').toString(), 'hi', 'the same seed twice is idempotent');
  assert.ok(e.seed('', 0).length <= 4, 'an empty text seeds an empty state');
});

test('open: a consistent stored state opens; null, stale or unreadable ydoc asks for a rebuild and opens nothing', () => {
  const e = createYjsEngine();
  const good = e.seed('stored', 2);
  assert.deepEqual(e.open('a', { ydoc: good, content: 'stored', generation: 2 }), { status: 'ready' });
  assert.deepEqual(e.open('a', { ydoc: null, content: 'ignored', generation: 9 }), { status: 'ready' }, 'idempotent once open');
  assert.equal(e.openCount(), 1);
  const rebuilds = [
    ['null ydoc (legacy)', null, 'legacy text', 0],
    ['stale projection (content-only write)', good, 'newer text', 2],
    ['unreadable ydoc', new Uint8Array([255, 255, 255, 1]), 'x', 5]
  ];
  for (const [label, ydoc, content, generation] of rebuilds) {
    const r = e.open('b-' + label, { ydoc, content, generation });
    assert.equal(r.status, 'rebuild', label);
    assert.equal(r.generation, generation + 1, label);
    assert.deepEqual(r.seed, e.seed(content, generation + 1), label);
  }
  assert.equal(e.openCount(), 1, 'a rebuild answer opens nothing');
  e.close('a'); e.close('a');
  assert.equal(e.openCount(), 0);
});

test('sync and apply: a client catches up, edits flow both ways, and the relay is the update itself', () => {
  const e = createYjsEngine();
  openWith(e, 'd', 'hello');
  const c = client();
  const { update, stateVector } = e.sync('d', Y.encodeStateVector(c.doc));
  Y.applyUpdate(c.doc, update, 'remote');
  assert.equal(c.text.toString(), 'hello');
  c.text.insert(5, ' world');
  const r = e.apply('d', c.sent[0]);
  assert.deepEqual(r, { ok: true, relay: c.sent[0] });
  assert.equal(e.snapshot('d').content, 'hello world');
  const lacking = Y.encodeStateAsUpdate(c.doc, stateVector); // what the server lacks
  assert.equal(e.apply('d', lacking).ok, true);
  assert.deepEqual(e.sync('d', Y.encodeStateVector(c.doc)).update.length <= 4, true, 'nothing left to send');
  assert.equal(e.sync('d', new Uint8Array([9, 9, 9])).update.length > 0, true, 'an unreadable state vector counts as empty: the full state');
});

test('apply: the update cap, in bytes, at the boundary', () => {
  const e = createYjsEngine({ maxUpdate: 100 });
  openWith(e, 'd', '');
  const c = client();
  c.text.insert(0, 'a'.repeat(60));
  assert.ok(c.sent[0].length > 60 && c.sent[0].length <= 100);
  assert.equal(e.apply('d', c.sent[0]).ok, true);
  const big = client();
  big.text.insert(0, 'b'.repeat(200));
  assert.deepEqual(e.apply('d', big.sent[0]), { ok: false, reason: 'too_large' });
  assert.equal(e.snapshot('d').content, 'a'.repeat(60), 'a refused update changes nothing');
});

test('apply: the text limit counts BYTES of the new characters, exactly at the boundary', () => {
  const e = createYjsEngine({ maxText: 20 });
  openWith(e, 'd', 'x'.repeat(10));
  const c = client(e.sync('d', Y.encodeStateVector(new Y.Doc())).update);
  c.text.insert(10, 'y'.repeat(10)); // 20 bytes in total: allowed
  assert.equal(e.apply('d', c.sent[0]).ok, true);
  c.text.insert(20, 'z'); // 21
  assert.deepEqual(e.apply('d', c.sent[1]), { ok: false, reason: 'too_large' });
  const m = createYjsEngine({ maxText: 20 });
  openWith(m, 'm', 'x'.repeat(14));
  const mc = client(m.sync('m', Y.encodeStateVector(new Y.Doc())).update);
  mc.text.insert(14, 'é'.repeat(3)); // 6 bytes: 20 in total, 3 characters
  assert.equal(m.apply('m', mc.sent[0]).ok, true);
  mc.text.insert(17, 'é'); // 22 bytes
  assert.deepEqual(m.apply('m', mc.sent[1]), { ok: false, reason: 'too_large' });
  const emoji = createYjsEngine({ maxText: 20 });
  openWith(emoji, 'e', 'x'.repeat(17));
  const ec = client(emoji.sync('e', Y.encodeStateVector(new Y.Doc())).update);
  ec.text.insert(17, '😀'); // 4 bytes, 2 UTF-16 units: 21
  assert.deepEqual(emoji.apply('e', ec.sent[0]), { ok: false, reason: 'too_large' });
});

test('apply: deleting makes room, and a replayed update is not counted twice', () => {
  const e = createYjsEngine({ maxText: 20 });
  openWith(e, 'd', 'x'.repeat(10));
  const c = client(e.sync('d', Y.encodeStateVector(new Y.Doc())).update);
  c.text.insert(10, 'y'.repeat(10));
  const first = c.sent[0];
  assert.equal(e.apply('d', first).ok, true);
  assert.equal(e.apply('d', first).ok, true, 'the replay adds nothing, so it is within the limit');
  assert.equal(e.snapshot('d').content, 'x'.repeat(10) + 'y'.repeat(10));
  c.text.delete(0, 10);
  assert.equal(e.apply('d', c.sent[1]).ok, true);
  c.text.insert(10, 'w'.repeat(10));
  assert.equal(e.apply('d', c.sent[2]).ok, true, 'after the delete there is room again');
});

test('apply: bad bytes never throw; anything but plain text content is refused', () => {
  const e = createYjsEngine();
  openWith(e, 'd', 'ok');
  for (const bad of [new Uint8Array([1, 2, 3]), new Uint8Array([]), new Uint8Array([255, 255, 255, 255, 255])]) {
    const r = e.apply('d', bad);
    assert.equal(r.ok, false);
  }
  assert.deepEqual(e.apply('d', 'not bytes'), { ok: false, reason: 'malformed' });
  const other = new Y.Doc();
  const ups = [];
  other.on('update', (u) => ups.push(u));
  other.getMap('m').set('k', 'v');
  other.getText('other').insert(0, 'elsewhere');
  other.getText('t').insertEmbed ? other.getText('t').insertEmbed(0, { a: 1 }) : null;
  for (const u of ups) assert.deepEqual(e.apply('d', u), { ok: false, reason: 'malformed' });
  assert.equal(e.snapshot('d').content, 'ok');
});

test('an update whose dependencies are missing stays pending and does not break the document', () => {
  const e = createYjsEngine();
  openWith(e, 'd', 'abc');
  const c = client(e.sync('d', Y.encodeStateVector(new Y.Doc())).update);
  c.text.insert(3, 'd'); c.text.insert(4, 'e');
  assert.equal(e.apply('d', c.sent[1]).ok, true, 'the second update arrives first');
  assert.equal(e.snapshot('d').content, 'abc');
  assert.equal(e.apply('d', c.sent[0]).ok, true);
  assert.equal(e.snapshot('d').content, 'abcde', 'both applied once the gap is filled');
});

test('snapshot and mergeStored: two replicas that each saw different edits converge, in either order', () => {
  const a = createYjsEngine(); const b = createYjsEngine();
  const stored = a.seed('base', 0);
  for (const e of [a, b]) assert.deepEqual(e.open('d', { ydoc: stored, content: 'base', generation: 0 }), { status: 'ready' });
  const ca = client(a.sync('d', Y.encodeStateVector(new Y.Doc())).update);
  const cb = client(b.sync('d', Y.encodeStateVector(new Y.Doc())).update);
  ca.text.insert(0, 'A:'); cb.text.insert(4, ':B');
  a.apply('d', ca.sent[0]); b.apply('d', cb.sent[0]);
  const sa = a.snapshot('d'); const sb = b.snapshot('d');
  assert.notEqual(sa.content, sb.content);
  const ma = a.mergeStored('d', sb.ydoc); const mb = b.mergeStored('d', sa.ydoc);
  assert.equal(ma.content, mb.content);
  assert.equal(ma.content, 'A:base:B');
  assert.deepEqual(a.mergeStored('d', sb.ydoc).ydoc, ma.ydoc, 'merging the same state again changes nothing');
  assert.equal(a.openBytes(), ma.ydoc.length, 'a merge updates the byte count');
  const peer = new Y.Doc(); Y.applyUpdate(peer, sa.ydoc); Y.applyUpdate(peer, ma.diff);
  assert.equal(peer.getText('t').toString(), 'A:base:B', 'the diff brings a client that had the old state up to date');
  assert.equal(sa.textBytes, bytes(sa.content));
  assert.throws(() => a.mergeStored('d', new Uint8Array([255, 255, 255, 1])));
});

test('replaceText: one transaction whose update turns every other copy into the new text, even after a concurrent edit', () => {
  const e = createYjsEngine();
  openWith(e, 'd', 'old text');
  const c = client(e.sync('d', Y.encodeStateVector(new Y.Doc())).update);
  const update = e.replaceText('d', 'brand new');
  assert.equal(e.snapshot('d').content, 'brand new');
  c.text.insert(3, 'XX'); // concurrent client edit made before it saw the replace
  Y.applyUpdate(c.doc, update, 'remote');
  assert.equal(c.text.toString().replace('XX', ''), 'brand new', 'the old text is gone; only a concurrent insert can remain');
  assert.equal(e.apply('d', c.sent[0]).ok, true);
  assert.equal(e.snapshot('d').content, c.text.toString(), 'server and client converge');
  e.replaceText('d', '');
  assert.equal(e.snapshot('d').content, '');
});

test('openCount and openBytes follow open, snapshot, merge and close', () => {
  const e = createYjsEngine();
  assert.deepEqual([e.openCount(), e.openBytes()], [0, 0]);
  const s1 = e.seed('aaaa', 0); const s2 = e.seed('bbbbbbbb', 0);
  e.open('one', { ydoc: s1, content: 'aaaa', generation: 0 });
  e.open('two', { ydoc: s2, content: 'bbbbbbbb', generation: 0 });
  assert.deepEqual([e.openCount(), e.openBytes()], [2, s1.length + s2.length]);
  const c = client(e.sync('one', Y.encodeStateVector(new Y.Doc())).update);
  c.text.insert(4, 'c'.repeat(50));
  e.apply('one', c.sent[0]);
  const snap = e.snapshot('one');
  assert.equal(e.openBytes(), snap.ydoc.length + s2.length);
  e.close('one');
  assert.deepEqual([e.openCount(), e.openBytes()], [1, s2.length]);
  assert.throws(() => e.snapshot('one'), /not open/);
});

test('assertCollabEngine (the startup check of server.js, D5): accepts the real engine, rejects undefined, {} and a partial engine', () => {
  assertCollabEngine(createYjsEngine());
  assert.throws(() => assertCollabEngine(undefined), /not wired/);
  assert.throws(() => assertCollabEngine({}), /missing: seed, open/);
  const partial = createYjsEngine();
  delete partial.mergeStored;
  assert.throws(() => assertCollabEngine(partial), /missing: mergeStored/);
});
