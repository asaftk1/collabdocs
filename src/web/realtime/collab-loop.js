// The persist loop of collaborative documents (P2-F1 PL-1, PL-4, 2f-4): the web layer owns the timers and calls the
// use cases, like the session sweep. One staggered timer per open document (P2-F3): its first tick is offset by a hash of
// the document id, so the ticks of different documents never fire in one burst. Each tick calls U18 (merge, and persist
// when something local changed), sends the merge diff to the local room, and releases (U19) a document that nobody has
// open on this replica for `idleMs` and that is clean. Nothing here decides anything about text or rights.
const { sha256 } = require('../http/middleware/session');

const defaults = { intervalMs: 1000, idleMs: 60000, dirtyBytesCap: 64 * 1024 * 1024, flushDeadlineMs: 5000, membersTtlMs: 500 };
const noopMetrics = new Proxy({}, { get: () => () => {} });

function createCollabLoop({ application, log, metrics = noopMetrics, config = {}, timers = { setTimeout, clearTimeout }, clock = () => Date.now() }) {
  const cfg = { ...defaults, ...config };
  let realtime = null;
  const docs = new Map(); // docId -> { savedBy, rev, dirtyBytes, lastMemberAt, lastActivity, timer, running, releasing }
  let members = { at: 0, set: new Set() };

  const offsetFor = (docId) => parseInt(sha256(docId).slice(0, 8), 16) % cfg.intervalMs;

  function localMembers() {
    const t = clock();
    if (t - members.at > cfg.membersTtlMs) {
      const set = new Set();
      for (const c of realtime.localConnections()) for (const d of c.docs) set.add(d.docId);
      members = { at: t, set };
    }
    return members.set;
  }

  function schedule(docId, delay) {
    const e = docs.get(docId);
    if (!e || cfg.manual) return;
    e.timer = timers.setTimeout(() => tick(docId), delay);
    if (e.timer && e.timer.unref) e.timer.unref();
  }

  async function tick(docId) {
    const e = docs.get(docId);
    if (!e || e.running) return;
    e.running = true;
    const rev = e.rev;
    const savedBy = e.savedBy;
    try {
      const r = await application.persistDocument({ docId, savedBy });
      for (const diff of r.diffs) {
        if (diff.length > 2) realtime.broadcastLocalToDoc(docId, 'update', { docId, update: diff });
      }
      if (r.reset) {
        metrics.collabGenerationResync('server');
        realtime.broadcastLocalToDoc(docId, 'reset', { docId, generation: r.generation, reason: 'compacted' });
      }
      for (let i = 0; i < r.retries; i++) metrics.collabCasRetry();
      if (r.newlyFrozen) {
        metrics.collabFrozen(r.frozen);
        metrics.collabPersist('frozen');
        log('warn', { msg: 'collaborative document frozen', docId, reason: r.frozen });
      }
      if (r.wrote) {
        metrics.collabPersist('ok');
        metrics.collabPersistBytes(r.ydocBytes);
      } else if (savedBy !== null && !r.newlyFrozen && !r.frozen) {
        metrics.collabPersist('unchanged');
      }
      if (savedBy !== null && (r.wrote || !r.frozen || r.frozen === 'fragmented') && e.rev === rev) {
        e.savedBy = null;
        e.dirtyBytes = 0;
      } else if (savedBy !== null && r.frozen === 'text') {
        e.savedBy = null; // frozen: nothing more can be persisted until the text is replaced; the editors are told on their next update
        e.dirtyBytes = 0;
      }
      if (docs.get(docId) === e && e.savedBy === null && !localMembers().has(docId)) {
        if (clock() - e.lastMemberAt >= cfg.idleMs) {
          e.running = false;
          return release(docId);
        }
      } else {
        e.lastMemberAt = clock();
      }
    } catch (err) {
      metrics.collabPersist('error');
      log.error('collab persist failed: ' + docId, err, 'storage');
    }
    e.running = false;
    if (docs.get(docId) === e) schedule(docId, cfg.intervalMs);
  }

  async function release(docId) {
    const e = docs.get(docId);
    if (!e || e.savedBy !== null) return false;
    e.releasing = true;
    if (e.timer) timers.clearTimeout(e.timer);
    try {
      const r = await application.releaseDocument({ docId });
      const result = r.compacted ? 'compacted' : ({ busy: 'skipped_busy', unknown_members: 'skipped_unknown', conflict: 'conflict', small: 'small' }[r.reason]);
      if (result) metrics.collabCompaction(result);
      docs.delete(docId);
      return true;
    } catch (err) {
      log.error('collab release failed: ' + docId, err, 'storage');
      e.releasing = false;
      schedule(docId, cfg.intervalMs);
      return false;
    }
  }

  return {
    attach(gateway) {
      realtime = gateway;
    },
    offsetFor,
    isTracked: (docId) => docs.has(docId),
    isReleasing: (docId) => Boolean(docs.get(docId) && docs.get(docId).releasing),

    // Called after a successful sync: the document is open on this replica from now on.
    track(docId) {
      if (docs.has(docId)) {
        docs.get(docId).lastMemberAt = clock();
        return;
      }
      docs.set(docId, { savedBy: null, rev: 0, dirtyBytes: 0, lastMemberAt: clock(), lastActivity: clock(), timer: null, running: false, releasing: false });
      schedule(docId, offsetFor(docId));
    },

    // Called after an accepted update: the document is dirty and `userId` is the last editor.
    touch(docId, userId, bytes) {
      const e = docs.get(docId);
      if (!e) return;
      e.savedBy = userId;
      e.rev++;
      e.dirtyBytes += bytes;
      e.lastActivity = clock();
    },

    dirtyBytes() {
      let sum = 0;
      for (const e of docs.values()) sum += e.dirtyBytes;
      return sum;
    },
    dirtyBytesCap: cfg.dirtyBytesCap,

    // Least recently used clean document that nobody has open here (the cap of open documents, AC-F22).
    async evictOne() {
      const watched = localMembers();
      let pick = null;
      for (const [docId, e] of docs) {
        if (e.savedBy === null && !e.running && !e.releasing && !watched.has(docId) && (!pick || e.lastActivity < pick.e.lastActivity)) pick = { docId, e };
      }
      return pick ? release(pick.docId) : false;
    },

    tick,
    release,

    // SIGTERM: every dirty document is persisted once, within a deadline.
    async flushAll() {
      const work = [...docs.entries()].filter(([, e]) => e.savedBy !== null).map(([docId, e]) => {
        if (e.timer) timers.clearTimeout(e.timer);
        return tick(docId);
      });
      let timer;
      const deadline = new Promise((resolve) => { timer = setTimeout(resolve, cfg.flushDeadlineMs); });
      await Promise.race([Promise.allSettled(work), deadline]);
      clearTimeout(timer);
      return [...docs.values()].filter((e) => e.savedBy !== null).length; // still dirty
    },

    stop() {
      for (const e of docs.values()) if (e.timer) timers.clearTimeout(e.timer);
    },
    size: () => docs.size
  };
}

module.exports = { createCollabLoop, defaults };
