// Collaborative-editing engine on Yjs (P2-F1, P2-F3): implements CollabEngine (src/infrastructure/ports/collab.js).
// This is the only file of the app that imports yjs. No I/O and no timers: the merged document of each open
// document lives in memory; the use cases decide when to persist, merge and evict.
const Y = require('yjs');

const rootName = 't';
const defaults = { maxText: 102400, maxUpdate: 262144 };
const utf8 = (s) => Buffer.byteLength(s, 'utf8');
// Seed client ids sit in a fixed range far from the random 32-bit ids of real clients; one per generation.
const seedClientId = (generation) => (0x5eed0000 + generation) >>> 0;

function createYjsEngine({ maxText = defaults.maxText, maxUpdate = defaults.maxUpdate } = {}) {
  const open = new Map(); // docId -> { doc, text, bytes }

  function seed(text, generation) {
    const doc = new Y.Doc();
    doc.clientID = seedClientId(generation);
    if (text) doc.getText(rootName).insert(0, text);
    const bytes = Y.encodeStateAsUpdate(doc);
    doc.destroy();
    return bytes;
  }

  function entry(docId) {
    const e = open.get(docId);
    if (!e) throw new Error('collab: document is not open: ' + docId);
    return e;
  }

  function track(e, ydoc) {
    e.bytes = ydoc.length;
  }

  // Exact byte length of the text. shortcut: a full toString on every near-limit check (about 1 ms at 100 KB);
  // bounds avoid it for small documents; upgrade to an incrementally kept count if the load test shows the cost.
  function textBytes(e, insertedBytes) {
    const units = e.text.length; // UTF-16 units: 1 to 3 UTF-8 bytes each
    if (units * 3 + insertedBytes <= maxText) return { bytes: null, ok: true };
    if (units + insertedBytes > maxText) return { bytes: null, ok: false };
    const bytes = utf8(e.text.toString());
    return { bytes, ok: bytes + insertedBytes <= maxText };
  }

  // The bytes the update would ADD to the text, counting only characters the document does not have yet, and
  // whether it carries anything but text. Throws on bytes that cannot be decoded.
  function inspect(e, update) {
    const have = Y.decodeStateVector(Y.encodeStateVector(e.doc));
    const { structs } = Y.decodeUpdate(update);
    let inserted = 0;
    for (const s of structs) {
      const known = have.get(s.id.client) || 0;
      const fresh = Math.max(0, s.id.clock + s.length - Math.max(known, s.id.clock)); // units not yet in the document
      if (s instanceof Y.GC || s instanceof Y.Skip || (s instanceof Y.Item && s.content instanceof Y.ContentDeleted)) continue;
      if (!(s instanceof Y.Item) || !(s.content instanceof Y.ContentString) || s.parentSub ||
          (typeof s.parent === 'string' && s.parent !== rootName)) {
        return { foreign: true };
      }
      if (fresh > 0) {
        const skip = s.length - fresh; // leading units already present
        inserted += utf8(s.content.str.slice(skip));
      }
    }
    return { inserted };
  }

  return {
    seed,

    open(docId, { ydoc, content, generation }) {
      if (open.has(docId)) return { status: 'ready' };
      const rebuild = () => ({ status: 'rebuild', seed: seed(content, generation + 1), generation: generation + 1 });
      if (!ydoc) return rebuild();
      const doc = new Y.Doc();
      try {
        Y.applyUpdate(doc, ydoc);
      } catch (err) {
        doc.destroy();
        return rebuild();
      }
      const text = doc.getText(rootName);
      if (text.toString() !== content) {
        doc.destroy();
        return rebuild();
      }
      open.set(docId, { doc, text, bytes: ydoc.length });
      return { status: 'ready' };
    },

    close(docId) {
      const e = open.get(docId);
      if (e) {
        e.doc.destroy();
        open.delete(docId);
      }
    },

    sync(docId, clientStateVector) {
      const e = entry(docId);
      let sv;
      try {
        Y.decodeStateVector(clientStateVector);
        sv = clientStateVector;
      } catch (err) {
        sv = undefined;
      }
      return { update: Y.encodeStateAsUpdate(e.doc, sv), stateVector: Y.encodeStateVector(e.doc) };
    },

    apply(docId, update) {
      const e = entry(docId);
      if (!(update instanceof Uint8Array)) return { ok: false, reason: 'malformed' };
      if (update.length > maxUpdate) return { ok: false, reason: 'too_large' };
      let info;
      try {
        info = inspect(e, update);
      } catch (err) {
        return { ok: false, reason: 'malformed' };
      }
      if (info.foreign) return { ok: false, reason: 'malformed' };
      if (!textBytes(e, info.inserted).ok) return { ok: false, reason: 'too_large' };
      try {
        Y.applyUpdate(e.doc, update, 'client');
      } catch (err) {
        return { ok: false, reason: 'malformed' };
      }
      return { ok: true, relay: update };
    },

    snapshot(docId) {
      const e = entry(docId);
      const ydoc = Y.encodeStateAsUpdate(e.doc);
      track(e, ydoc);
      const content = e.text.toString();
      return { ydoc, content, textBytes: utf8(content) };
    },

    mergeStored(docId, stored) {
      const e = entry(docId);
      const before = Y.encodeStateVector(e.doc);
      Y.applyUpdate(e.doc, stored, 'stored');
      const ydoc = Y.encodeStateAsUpdate(e.doc);
      track(e, ydoc);
      return { ydoc, content: e.text.toString(), diff: Y.encodeStateAsUpdate(e.doc, before) };
    },

    replaceText(docId, text) {
      const e = entry(docId);
      const before = Y.encodeStateVector(e.doc);
      e.doc.transact(() => {
        e.text.delete(0, e.text.length);
        if (text) e.text.insert(0, text);
      }, 'replace');
      return Y.encodeStateAsUpdate(e.doc, before);
    },

    openCount: () => open.size,
    openBytes: () => [...open.values()].reduce((sum, e) => sum + e.bytes, 0)
  };
}

const engineMethods = ['seed', 'open', 'close', 'sync', 'apply', 'snapshot', 'mergeStored', 'replaceText', 'openCount', 'openBytes'];

// The startup check of server.js (P2-F1 D5): `collab` is required, and createApplication does not check it, so a missing
// or partial engine is caught once, before the server listens. Throws an Error naming what is missing.
function assertCollabEngine(engine) {
  if (!engine || typeof engine !== 'object') throw new Error('collab engine is not wired');
  const missing = engineMethods.filter((m) => typeof engine[m] !== 'function');
  if (missing.length > 0) throw new Error('collab engine is missing: ' + missing.join(', '));
}

module.exports = { createYjsEngine, assertCollabEngine, engineMethods };
