// Collaborative-editing use cases U16-U19 and the shared steps U4/U13 use (2f-4; P2-F1, P2-F3). The engine
// (the CollabEngine port) holds each open document's merged state in memory; this module decides when to open it,
// merge the stored state, persist and release it. State kept here is per replica and per open document:
// `known` (the stored version and generation this replica last merged or wrote, and the hash of its own
// snapshot at that moment), and `frozen`. Nothing here imports a library: the engine, storage and the gateway are injected.
//
// Results are plain objects, never thrown ApplicationErrors, for the outcomes a socket client can cause
// (not_found, busy, forbidden, frozen, too_large, malformed): they are protocol answers, not HTTP statuses.
const crypto = require('node:crypto');
const { Document, MAX_CONTENT_BYTES } = require('../domain/document');
const { DomainError } = require('../domain/errors');

const sha256 = (data) => crypto.createHash('sha256').update(data).digest('hex');

// P2-F1 PL-4 and P2-F3: the numbers are provisional until the 2f-4 load test.
const defaultLimits = {
  maxOpen: 500,
  openBudgetBytes: 48 * 1024 * 1024,
  compactBytes: 256 * 1024,
  fragmentBytes: 1024 * 1024,
  maxText: MAX_CONTENT_BYTES,
  maxAttempts: 5
};

const cache = new WeakMap(); // deps object -> steps, so every use case built from one deps shares one state

function collabSteps(d) {
  if (cache.has(d)) return cache.get(d);
  const steps = createSteps(d);
  cache.set(d, steps);
  return steps;
}

function createSteps(d) {
  // Dependencies are read from `d` at each use, never captured: a caller may replace d.documents later (tests do).
  const limits = { ...defaultLimits, ...(d.collabLimits || {}) };
  const known = new Map(); // docId -> { version, generation, hash }
  const frozen = new Map(); // docId -> 'text' | 'fragmented'
  const opening = new Map(); // docId -> Promise (concurrent first syncs share one open)

  function drop(docId) {
    d.collab.close(docId);
    known.delete(docId);
    frozen.delete(docId);
  }

  // Opens the document on this replica: read the stored state, let the engine check it, and rebuild when it asks
  // (P2-F1 D3, amended 2f-3): write the seed with one compare-and-set, then open it; if another replica won, read again.
  // `force` skips the cap and the budget (PUT and restore must work); it returns false when the document is not there.
  async function open(docId, { force = false } = {}) {
    if (known.has(docId)) return 'ready';
    if (opening.has(docId)) return opening.get(docId);
    if (!force && (d.collab.openCount() >= limits.maxOpen || d.collab.openBytes() >= limits.openBudgetBytes)) return 'busy';
    const run = (async () => {
      for (let attempt = 0; attempt < limits.maxAttempts; attempt++) {
        const stored = await d.documents.loadCollab(docId);
        if (!stored) return 'not_found';
        const r = d.collab.open(docId, stored);
        if (r.status === 'ready') {
          known.set(docId, { version: stored.version, generation: stored.generation, hash: sha256(d.collab.snapshot(docId).ydoc) });
          return 'ready';
        }
        const won = await d.documents.compact({ id: docId, expectedVersion: stored.version, expectedGeneration: stored.generation, ydoc: r.seed });
        if (won) {
          d.collab.open(docId, { ydoc: r.seed, content: stored.content, generation: r.generation });
          known.set(docId, { version: won.version, generation: won.generation, hash: sha256(d.collab.snapshot(docId).ydoc) });
          return 'ready';
        }
      }
      throw new Error('collab: could not open document ' + docId + ' after ' + limits.maxAttempts + ' attempts');
    })();
    opening.set(docId, run);
    try {
      return await run;
    } finally {
      opening.delete(docId);
    }
  }

  // D1: bring this replica's state in step with the stored one. Reads only version and generation when they are
  // what this replica last wrote. A different generation (compacted or rebuilt elsewhere) or a ydoc written by
  // old code reopens the document from storage, and the caller tells its local clients to reset.
  // `queueDrops` is for the persist tick only (never inside exclusive: PUT and restore call this with it off, from inside
  // their own slot): the drop and reopen then wait for the document's PUT or restore in flight (2f-6), so they cannot close
  // the document under it. Once it has the slot it looks again, because that call may have reopened or released the document.
  async function syncWithStore(docId, { full = false, queueDrops = false } = {}) {
    const k = known.get(docId);
    const stored = await d.documents.loadCollab(docId, full ? undefined : k);
    if (!stored) return { gone: true };
    if (stored.unchanged) return { diff: null };
    if (stored.generation !== k.generation || !stored.ydoc) {
      if (queueDrops) return exclusive(docId, async () => (known.has(docId) ? syncWithStore(docId, { full: true }) : { gone: true }));
      drop(docId);
      const r = await open(docId, { force: true });
      return r === 'ready' ? { reset: true } : { gone: true };
    }
    const m = d.collab.mergeStored(docId, stored.ydoc);
    k.version = stored.version;
    return { diff: m.diff };
  }

  // One PUT or restore per document at a time on this replica (2f-6 fix): two of them interleaving let the first one's
  // drop (a lost write, or the release after a save) close the document under the second, which then threw
  // "not open" and answered 503 instead of 409. A queued call runs its whole path again (load, version check, flush).
  // The tail never rejects, so a throw in one call (storage error, too_large) never blocks the next one.
  const tails = new Map(); // docId -> promise of the last queued call
  function exclusive(docId, fn) {
    const run = (tails.get(docId) || Promise.resolve()).then(fn);
    const tail = run.then(() => {}, () => {});
    tails.set(docId, tail);
    tail.then(() => { if (tails.get(docId) === tail) tails.delete(docId); });
    return run;
  }

  const setFrozen = (docId, reason) => {
    const first = !frozen.has(docId);
    frozen.set(docId, reason);
    return first;
  };

  return {
    limits, known, frozen, drop, open, syncWithStore, setFrozen, exclusive,

    // PUT and restore, step 1 (D2): open if needed, merge what peers stored, and return the live text.
    async flush(docId) {
      const r = await open(docId, { force: true });
      if (r !== 'ready') return null;
      const synced = await syncWithStore(docId);
      if (synced.gone) return null;
      return { content: d.collab.snapshot(docId).content, generation: known.get(docId).generation };
    },

    // PUT and restore, step 2: replace the text in the engine, persist it with the caller's rows in ONE write, relay
    // the replace to every editor. A lost write closes the document (its memory no longer matches storage); clients
    // re-sync on their next update.
    async replaceAndSave({ docId, content, savedBy, version, at, rows, extra }) {
      const k = known.get(docId);
      const update = d.collab.replaceText(docId, content);
      const snap = d.collab.snapshot(docId);
      const saved = await d.documents.saveContent({
        id: docId, expectedVersion: version, content: snap.content, savedBy, now: at, revisions: rows,
        ydoc: snap.ydoc, expectedGeneration: k.generation, ...extra
      });
      if (!saved) {
        drop(docId);
        return null;
      }
      k.version = saved.version;
      k.hash = sha256(snap.ydoc);
      frozen.delete(docId);
      d.realtime.broadcastUpdateToDoc(docId, 'update', { docId, update });
      return saved;
    },

    // After PUT or restore: a document nobody has open on this replica does not stay in memory.
    releaseIfUnwatched(docId) {
      if (!d.realtime.localConnections().some((c) => c.docs.some((x) => x.docId === docId))) drop(docId);
    }
  };
}

/**
 * U16 SyncDocument. Input { docId, stateVector }. Output { ok: true, update, stateVector, generation, frozen } or
 * { ok: false, reason: 'not_found' | 'busy' }. Opens the document if needed (D3 rebuild included); storage errors pass through.
 */
const syncDocument = (d) => async ({ docId, stateVector }) => {
  const s = collabSteps(d);
  const r = await s.open(docId);
  if (r !== 'ready') return { ok: false, reason: r };
  const { update, stateVector: own } = d.collab.sync(docId, stateVector);
  return { ok: true, update, stateVector: own, generation: s.known.get(docId).generation, frozen: s.frozen.get(docId) || null };
};

/**
 * U17 ApplyUpdate. Input { docId, update, canEdit } (canEdit is the right stored when the connection joined,
 * PL-3). Output { ok: true, relay } or { ok: false, reason: 'forbidden'|'frozen'|'too_large'|'malformed'|'not_found' }.
 * No storage access: updates keep flowing while the database is down (P2-D3c).
 */
const applyUpdate = (d) => async ({ docId, update, canEdit }) => {
  const s = collabSteps(d);
  if (canEdit !== true) return { ok: false, reason: 'forbidden' };
  if (!s.known.has(docId)) return { ok: false, reason: 'not_found' };
  if (s.frozen.has(docId)) return { ok: false, reason: 'frozen' };
  const r = d.collab.apply(docId, update);
  return r.ok ? { ok: true, relay: r.relay } : { ok: false, reason: r.reason };
};

/**
 * U18 PersistDocument (the persist tick, D1). Input { docId, savedBy } (savedBy: the last editor since the previous
 * persist, or null when there is nothing local to write: the tick then only merges). Output { wrote, saved?:
 * { version, generation, hash }, ydocBytes, diffs, frozen, newlyFrozen, reset, generation (with reset), retries }. `diffs` are updates the merge added, for the
 * local room; `reset` means the lineage changed elsewhere and the local clients must resync. Bounded compare-and-set
 * retries; a persist with no change writes nothing and does not bump `version`. Throws on storage errors and when the retries run out.
 */
const persistDocument = (d) => async ({ docId, savedBy }) => {
  const s = collabSteps(d);
  const out = { wrote: false, diffs: [], frozen: null, newlyFrozen: false, reset: false, retries: 0 };
  for (let attempt = 0; attempt <= s.limits.maxAttempts; attempt++) {
    const k = s.known.get(docId);
    if (!k) return out;
    const synced = await s.syncWithStore(docId, { full: attempt > 0, queueDrops: true });
    if (synced.gone) {
      s.drop(docId);
      return out;
    }
    if (synced.reset) return { ...out, reset: true, generation: s.known.get(docId).generation, frozen: s.frozen.get(docId) || null };
    if (synced.diff) out.diffs.push(synced.diff);
    const snap = d.collab.snapshot(docId);
    if (snap.textBytes > s.limits.maxText) {
      out.newlyFrozen = s.setFrozen(docId, 'text');
      return { ...out, frozen: 'text' };
    }
    if (snap.ydoc.length > s.limits.fragmentBytes) out.newlyFrozen = s.setFrozen(docId, 'fragmented') || out.newlyFrozen;
    out.frozen = s.frozen.get(docId) || null;
    const hash = sha256(snap.ydoc);
    // Never move k.hash without a write: an update that lands between the caller's dirty check and this snapshot would
    // then look unchanged on the next tick and never be persisted.
    if (savedBy === null || hash === k.hash) return out;
    const state = await d.documents.load(docId);
    if (!state) {
      s.drop(docId);
      return out;
    }
    if (state.version !== k.version) {
      out.retries++;
      continue;
    }
    const doc = Document.load(state);
    const at = d.now();
    let rows;
    try {
      rows = doc.persistLive(savedBy, snap.content, at);
    } catch (err) {
      if (err instanceof DomainError && err.code === 'limit_reached' && err.details && err.details.reason === 'content_too_large') {
        out.newlyFrozen = s.setFrozen(docId, 'text');
        return { ...out, frozen: 'text' };
      }
      throw err;
    }
    const saved = await d.documents.saveContent({
      id: docId, expectedVersion: k.version, content: snap.content, savedBy, now: at,
      revisions: rows.map((r) => ({ ...r })), ydoc: snap.ydoc, expectedGeneration: k.generation
    });
    if (!saved) {
      out.retries++;
      continue;
    }
    k.version = saved.version;
    k.hash = hash;
    d.dispatch(doc.pullEvents(), { saved });
    return { ...out, wrote: true, ydocBytes: snap.ydoc.length, saved: { version: saved.version, generation: saved.generation, hash: sha256(saved.content) } };
  }
  throw new Error('collab: persist of ' + docId + ' lost the compare-and-set ' + s.limits.maxAttempts + ' times');
};

/**
 * U19 ReleaseDocument (P2-F3). Input { docId }: the document is clean and no local connection has it. Output
 * { released, compacted, reason? }. A document over the compaction trigger is compacted first, only when nobody
 * is connected on ANY replica (the cluster count is 0; null, unknown, skips it) and by one compare-and-set, so a
 * persist that raced it wins. Then the document leaves memory. Failures of the compaction never keep it in memory.
 * It takes the per-document queue of PUT and restore (2f-6 fix): a release must not close a document under a PUT that is
 * between its flush and its write, and a call queued behind a PUT finds the document already gone.
 */
const releaseDocument = (d) => ({ docId }) => collabSteps(d).exclusive(docId, async () => {
  const s = collabSteps(d);
  const k = s.known.get(docId);
  if (!k) return { released: false, compacted: false };
  let compacted = false;
  let reason;
  const snap = d.collab.snapshot(docId);
  if (snap.ydoc.length > s.limits.compactBytes) {
    try {
      const members = await d.realtime.clusterMemberCount(docId);
      if (members === null) reason = 'unknown_members';
      else if (members > 0) reason = 'busy';
      else {
        const seed = d.collab.seed(snap.content, k.generation + 1);
        compacted = Boolean(await d.documents.compact({ id: docId, expectedVersion: k.version, expectedGeneration: k.generation, ydoc: seed }));
        if (!compacted) reason = 'conflict';
      }
    } catch (err) {
      reason = 'error';
    }
  } else {
    reason = 'small';
  }
  s.drop(docId);
  return { released: true, compacted, reason };
});

module.exports = { collabSteps, syncDocument, applyUpdate, persistDocument, releaseDocument };
