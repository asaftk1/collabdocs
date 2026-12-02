// 2f-4 (P2-F1 PL-1, PL-4, P2-F3): the persist loop of the web layer (src/web/realtime/collab-loop.js) with a stub
// application, a stub gateway, injected timers and a manual clock. It decides when to call U18 and U19, never what they do.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createCollabLoop } = require('../../src/web/realtime/collab-loop');

function setup(config = {}, { manual = true } = {}) {
  const t = { now: 0 };
  const calls = { persist: [], release: [], local: [], metrics: [], logs: [], timers: [] };
  const members = new Set();
  const app = {
    persistResult: () => ({ wrote: false, diffs: [], frozen: null, newlyFrozen: false, reset: false, retries: 0 }),
    persistDocument: async (input) => { calls.persist.push(input); return app.persistResult(input); },
    releaseDocument: async (input) => { calls.release.push(input); return app.releaseResult ? app.releaseResult(input) : { released: true, compacted: false, reason: 'small' }; }
  };
  const realtime = {
    localConnections: () => [{ id: 'c', docs: [...members].map((docId) => ({ docId, canEdit: true })) }],
    broadcastLocalToDoc: (docId, event, payload) => calls.local.push({ docId, event, payload })
  };
  const metrics = new Proxy({}, { get: (_, name) => (...args) => calls.metrics.push([name, ...args]) });
  const log = Object.assign((...a) => calls.logs.push(a), { error: (...a) => calls.logs.push(['error', ...a]) });
  const timers = {
    setTimeout: (fn, ms) => { const h = { fn, ms, unref() {} }; calls.timers.push(h); return h; },
    clearTimeout: (h) => { h.cleared = true; }
  };
  const loop = createCollabLoop({ application: app, log, metrics, config: { manual, membersTtlMs: -1, ...config }, timers, clock: () => t.now });
  loop.attach(realtime);
  return { loop, app, calls, members, t, metricNames: () => calls.metrics.map((m) => m[0] + (m[1] === undefined ? '' : ':' + m[1])) };
}

test('stagger: the first tick is offset by a hash of the document id, below the interval, and ids spread; later ticks every interval', () => {
  const s = setup({ intervalMs: 1000 }, { manual: false });
  assert.equal(s.loop.offsetFor('doc-a'), s.loop.offsetFor('doc-a'));
  const offsets = new Set(Array.from({ length: 60 }, (_, i) => s.loop.offsetFor('doc-' + i)));
  assert.ok([...offsets].every((o) => o >= 0 && o < 1000));
  assert.ok(offsets.size > 40, 'ticks of different documents do not fire together: ' + offsets.size + ' distinct offsets of 60');
  s.loop.track('doc-a');
  assert.equal(s.calls.timers.length, 1);
  assert.equal(s.calls.timers[0].ms, s.loop.offsetFor('doc-a'));
  return s.calls.timers[0].fn().then(() => {
    assert.equal(s.calls.timers[1].ms, 1000, 'then every interval');
    s.loop.stop();
    assert.equal(s.calls.timers[1].cleared, true);
  });
});

test('tick: passes the last editor, and clears dirty only when no newer update arrived meanwhile', async () => {
  const s = setup();
  s.loop.track('d');
  s.loop.touch('d', 'u1', 5);
  s.app.persistResult = (input) => {
    if (s.calls.persist.length === 1) s.loop.touch('d', 'u2', 3); // an update lands while the persist runs
    return { wrote: true, ydocBytes: 10, diffs: [], frozen: null, newlyFrozen: false, reset: false, retries: 0 };
  };
  await s.loop.tick('d');
  assert.deepEqual(s.calls.persist[0], { docId: 'd', savedBy: 'u1' });
  assert.equal(s.loop.dirtyBytes(), 8, 'still dirty: the newer update is not persisted yet');
  await s.loop.tick('d');
  assert.deepEqual(s.calls.persist[1], { docId: 'd', savedBy: 'u2' });
  assert.equal(s.loop.dirtyBytes(), 0);
  await s.loop.tick('d');
  assert.deepEqual(s.calls.persist[2], { docId: 'd', savedBy: null }, 'clean: the tick only merges');
});

test('tick: a failed persist keeps the document dirty, counts the error, logs it, and the next tick retries with the same editor', async () => {
  const s = setup();
  s.loop.track('d');
  s.loop.touch('d', 'u1', 4);
  s.app.persistResult = () => { throw new Error('db down'); };
  await s.loop.tick('d');
  assert.deepEqual(s.metricNames(), ['collabPersist:error']);
  assert.ok(s.calls.logs.some((l) => l[0] === 'error' && /collab persist failed: d/.test(l[1])));
  assert.equal(s.loop.dirtyBytes(), 4);
  s.app.persistResult = () => ({ wrote: true, ydocBytes: 1, diffs: [], frozen: null, newlyFrozen: false, reset: false, retries: 0 });
  await s.loop.tick('d');
  assert.deepEqual(s.calls.persist.map((c) => c.savedBy), ['u1', 'u1']);
  assert.equal(s.loop.dirtyBytes(), 0);
});

test('tick: the merge diff goes to the local room (an empty 2-byte diff does not), and a reset is sent with the generation', async () => {
  const s = setup();
  s.loop.track('d');
  s.app.persistResult = () => ({ wrote: false, diffs: [new Uint8Array([1, 2, 3, 4, 5]), new Uint8Array([0, 0])], frozen: null, newlyFrozen: false, reset: false, retries: 0 });
  await s.loop.tick('d');
  assert.deepEqual(s.calls.local.map((c) => [c.docId, c.event, c.payload.update.length]), [['d', 'update', 5]]);
  s.app.persistResult = () => ({ wrote: false, diffs: [], frozen: null, newlyFrozen: false, reset: true, generation: 3, retries: 0 });
  await s.loop.tick('d');
  assert.deepEqual(s.calls.local[1], { docId: 'd', event: 'reset', payload: { docId: 'd', generation: 3, reason: 'compacted' } });
  assert.ok(s.metricNames().includes('collabGenerationResync:server'));
});

test('metrics: ok with bytes, unchanged, frozen once, and one count per lost compare-and-set', async () => {
  const s = setup();
  s.loop.track('d');
  s.loop.touch('d', 'u', 1);
  s.app.persistResult = () => ({ wrote: true, ydocBytes: 77, diffs: [], frozen: null, newlyFrozen: false, reset: false, retries: 2 });
  await s.loop.tick('d');
  assert.deepEqual(s.calls.metrics, [['collabCasRetry'], ['collabCasRetry'], ['collabPersist', 'ok'], ['collabPersistBytes', 77]]);
  s.calls.metrics.length = 0;
  s.loop.touch('d', 'u', 1);
  s.app.persistResult = () => ({ wrote: false, diffs: [], frozen: null, newlyFrozen: false, reset: false, retries: 0 });
  await s.loop.tick('d');
  assert.deepEqual(s.metricNames(), ['collabPersist:unchanged']);
  s.calls.metrics.length = 0;
  s.loop.touch('d', 'u', 1);
  s.app.persistResult = () => ({ wrote: false, diffs: [], frozen: 'text', newlyFrozen: true, reset: false, retries: 0 });
  await s.loop.tick('d');
  assert.deepEqual(s.metricNames(), ['collabFrozen:text', 'collabPersist:frozen']);
  assert.equal(s.loop.dirtyBytes(), 0, 'a frozen document has nothing more to persist');
  s.calls.metrics.length = 0;
  s.loop.touch('d', 'u', 1);
  s.app.persistResult = () => ({ wrote: false, diffs: [], frozen: 'text', newlyFrozen: false, reset: false, retries: 0 });
  await s.loop.tick('d');
  assert.deepEqual(s.metricNames(), [], 'an already frozen document is not counted again');
});

test('eviction: never while dirty or watched; after idleMs without local members it releases and untracks, counting the compaction result', async () => {
  const s = setup({ idleMs: 60000 });
  s.loop.track('d');
  s.loop.touch('d', 'u', 1);
  s.app.persistResult = () => { throw new Error('db down'); };
  s.t.now = 120000;
  await s.loop.tick('d');
  assert.deepEqual(s.calls.release, [], 'dirty: never');
  s.app.persistResult = () => ({ wrote: true, ydocBytes: 1, diffs: [], frozen: null, newlyFrozen: false, reset: false, retries: 0 });
  s.members.add('d');
  s.t.now = 300000;
  await s.loop.tick('d'); // persists, clean, but a member is here
  s.t.now = 400000;
  await s.loop.tick('d');
  assert.deepEqual(s.calls.release, [], 'watched: never');
  s.members.clear();
  s.t.now = 400000 + 59999;
  await s.loop.tick('d');
  assert.deepEqual(s.calls.release, [], 'idle for just under idleMs');
  s.app.releaseResult = () => ({ released: true, compacted: true });
  s.t.now = 400000 + 60000;
  await s.loop.tick('d');
  assert.deepEqual(s.calls.release, [{ docId: 'd' }]);
  assert.equal(s.loop.isTracked('d'), false);
  assert.ok(s.metricNames().includes('collabCompaction:compacted'));
});

test('eviction: a member returning resets the idle clock', async () => {
  const s = setup({ idleMs: 60000 });
  s.loop.track('d');
  s.t.now = 50000;
  await s.loop.tick('d');
  s.members.add('d');
  s.t.now = 55000;
  await s.loop.tick('d'); // the member is back: the clock restarts at 55 s
  s.members.clear();
  s.t.now = 100000; // 45 s later: would be released if the clock had not been reset (100 > 60 from track)
  await s.loop.tick('d');
  assert.deepEqual(s.calls.release, []);
  s.t.now = 115000;
  await s.loop.tick('d');
  assert.equal(s.calls.release.length, 1);
});

test('evictOne: the least recently used document that is clean and unwatched; dirty and watched ones are never picked', async () => {
  const s = setup();
  const at = (ms, docId) => { s.t.now = ms; s.loop.track(docId); };
  at(0, 'watched'); at(0, 'dirty'); at(2, 'newer'); at(1, 'oldest');
  s.loop.touch('dirty', 'u', 1);
  s.members.add('watched');
  assert.equal(await s.loop.evictOne(), true);
  assert.deepEqual(s.calls.release, [{ docId: 'oldest' }]);
  assert.equal(await s.loop.evictOne(), true);
  assert.deepEqual(s.calls.release.map((c) => c.docId), ['oldest', 'newer']);
  assert.equal(await s.loop.evictOne(), false, 'only a dirty and a watched document are left');
});

test('flushAll persists every dirty document once and reports what is still dirty after the deadline', async () => {
  const s = setup({ flushDeadlineMs: 30 });
  for (const d of ['a', 'b', 'stuck', 'clean']) s.loop.track(d);
  for (const d of ['a', 'b', 'stuck']) s.loop.touch(d, 'u', 2);
  s.app.persistResult = (input) => (input.docId === 'stuck'
    ? new Promise(() => {})
    : { wrote: true, ydocBytes: 1, diffs: [], frozen: null, newlyFrozen: false, reset: false, retries: 0 });
  const stillDirty = await s.loop.flushAll();
  assert.deepEqual(s.calls.persist.map((c) => c.docId).sort(), ['a', 'b', 'stuck'], 'the clean document is not persisted');
  assert.equal(stillDirty, 1);
});

test('dirty bytes add up per update and are cleared by a persist', async () => {
  const s = setup();
  s.loop.track('a');
  s.loop.track('b');
  s.loop.touch('a', 'u', 10);
  s.loop.touch('a', 'u', 5);
  s.loop.touch('b', 'u', 7);
  s.loop.touch('unknown', 'u', 100); // not tracked: ignored
  assert.equal(s.loop.dirtyBytes(), 22);
  await s.loop.tick('a');
  assert.equal(s.loop.dirtyBytes(), 7);
});

test('release refuses a dirty document even when called directly (an update arriving during eviction is kept)', async () => {
  const s = setup();
  s.loop.track('d');
  s.loop.touch('d', 'u', 1);
  assert.equal(await s.loop.release('d'), false);
  assert.deepEqual(s.calls.release, []);
  assert.equal(s.loop.isTracked('d'), true);
});
