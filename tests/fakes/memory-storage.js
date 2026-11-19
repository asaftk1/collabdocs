// In-memory implementation of the storage interfaces (src/ports/storage.js), for unit tests only
// (P3-D4; never shipped: .dockerignore excludes tests/). It must behave like src/adapters/postgres.js;
// the shared contract files in tests/contract/ check that it does.
//
// - Check and write happen with no await in between, so a conditional write is as atomic as the SQL one.
// - Fault switch: `storage.down = true` makes every call fail; `storage.failNext(n)` fails the next n calls.
//   Failures reject with StorageUnavailableError, like the Postgres adapter.
// - Time comes from an injected clock (createFakeClock), so session expiry can be tested without waiting.
// - Constraints Postgres enforces are copied: unique id/email/WorkOS id, lower-case email, foreign keys
//   from documents and sessions to users, and the integer limit of `version`.
// - Phase 4 (P4-D7b): grants and revisions with the cascades on document delete, the title rule of
//   migration 005 (a storage error, like the CHECK), and the revision primary key. The fake never imports the
//   domain: the title rule is written here a second time; JavaScript's trim() removes exactly the set of
//   migration 005 (proven in tests/unit/domain-values.test.js), and length is counted in code points.
//   changeAccess loads, calls decide and writes with no await in between, so it is as serialized as the
//   row lock. Every stored time is the `now` the caller passes (createdAt <= updatedAt, point 6).
const { StorageUnavailableError } = require('../../src/errors');

const maxInteger = 2147483647;
const documentWhere = new Set(['id', 'ownerId', 'version']);
const documentValues = new Set(['content', 'version']);

function createFakeClock(start = Date.parse('2026-01-01T00:00:00.000Z')) {
  let now = start;
  return {
    now: () => now,
    advance(ms) {
      now += ms;
    }
  };
}

function checkCondition(where, allowed, what) {
  const keys = Object.keys(where || {});
  if (keys.length === 0) {
    throw new Error('empty ' + what);
  }
  for (const key of keys) {
    if (!allowed.has(key)) {
      throw new Error('unknown ' + what + ' field: ' + key);
    }
    if (where[key] === undefined) {
      throw new Error('undefined value in ' + what + ': ' + key);
    }
  }
  return keys;
}

// id and ownerId are uuid columns in Postgres: compared without regard to case, returned in lower case.
const uuidFields = new Set(['id', 'ownerId']);
const norm = (key, value) => (uuidFields.has(key) && typeof value === 'string' ? value.toLowerCase() : value);
const matches = (row, where) => Object.keys(where).every((key) => row[key] === norm(key, where[key]));
const copyDoc = (d) => ({
  id: d.id,
  title: d.title,
  content: d.content,
  version: d.version,
  ownerId: d.ownerId,
  createdAt: new Date(d.createdAt),
  updatedAt: new Date(d.updatedAt)
});
const titleIsValid = (t) => typeof t === 'string' && t.length > 0 && t === t.trim() && [...t].length <= 200;
const time = (t) => (t === null ? null : new Date(t));
const byGrantOrder = (a, b) => a.grantedAt - b.grantedAt || (a.userId < b.userId ? -1 : a.userId > b.userId ? 1 : 0);
const constraint = (message) => new StorageUnavailableError(new Error(message));

function createMemoryStorage({ clock = { now: () => Date.now() } } = {}) {
  const docs = []; // insertion order is kept (ties in updatedAt then keep it)
  const grants = []; // { docId, userId, level, grantedAt }
  const revisionRows = []; // { docId, number, content, savedBy, kind, restoredFrom, docVersion, createdAt }
  const sessionRows = new Map(); // tokenHash -> { userId, expiresAt, workosSessionId }
  const userRows = new Map(); // id -> { id, email, workosUserId }
  let failures = 0;

  const storage = {
    down: false,
    failNext(n = 1) {
      failures += n;
    }
  };

  // Called first, synchronously, by every method.
  function gate() {
    if (storage.down) {
      throw constraint('storage is down (fault switch)');
    }
    if (failures > 0) {
      failures--;
      throw constraint('injected failure (fault switch)');
    }
  }

  const now = () => clock.now();

  storage.documents = {
    async list(where) {
      checkCondition(where, documentWhere, 'condition');
      gate();
      return docs
        .filter((d) => matches(d, where))
        .map((d, i) => ({ d, i }))
        .sort((a, b) => b.d.updatedAt - a.d.updatedAt || a.i - b.i)
        .map(({ d }) => ({ id: d.id, title: d.title, updatedAt: new Date(d.updatedAt) }));
    },

    async create({ id, title, ownerId, now: at }) {
      gate();
      id = norm('id', id);
      ownerId = norm('ownerId', ownerId);
      if (docs.some((d) => d.id === id)) {
        throw constraint('duplicate key value violates unique constraint "documents_pkey"');
      }
      if (!userRows.has(ownerId)) {
        throw constraint('insert violates foreign key constraint "documents_owner_id_fkey"');
      }
      if (!titleIsValid(title)) {
        throw constraint('new row violates check constraint "documents_title_rule"');
      }
      const t = at ? at.getTime() : now();
      const doc = {
        id, title, content: '', version: 1, ownerId, createdAt: t, updatedAt: t,
        lastSavedBy: ownerId, lastRevisionNumber: null, lastRevisionAt: null, lastRevisionVersion: null
      };
      docs.push(doc);
      return copyDoc(doc);
    },

    async findOne(where) {
      checkCondition(where, documentWhere, 'condition');
      gate();
      const doc = docs.find((d) => matches(d, where));
      return doc ? copyDoc(doc) : null;
    },

    async updateWhere(where, values) {
      checkCondition(values, documentValues, 'update');
      checkCondition(where, documentWhere, 'condition');
      gate();
      if (values.version !== undefined && (!Number.isInteger(values.version) || values.version > maxInteger)) {
        throw constraint('integer out of range');
      }
      const doc = docs.find((d) => matches(d, where));
      if (!doc) {
        return null;
      }
      Object.assign(doc, values, { updatedAt: now() });
      return copyDoc(doc);
    },

    async deleteWhere(where) {
      checkCondition(where, documentWhere, 'condition');
      gate();
      let count = 0;
      for (let i = docs.length - 1; i >= 0; i--) {
        if (matches(docs[i], where)) {
          removeDoc(i);
          count++;
        }
      }
      return count;
    },

    // ----- Phase 4 (P4-D7b 7b-1) -----

    async load(id) {
      gate();
      const doc = docs.find((d) => d.id === norm('id', id));
      return doc ? stateOf(doc) : null;
    },

    async saveContent({ id, expectedVersion, content, savedBy, now: at, revisions }) {
      gate();
      const doc = docs.find((d) => d.id === norm('id', id) && d.version === expectedVersion);
      if (!doc) {
        return null;
      }
      if (doc.version + 1 > maxInteger) {
        throw constraint('integer out of range');
      }
      for (const r of revisions) {
        if (revisionRows.some((x) => x.docId === doc.id && x.number === r.number) || revisions.filter((x) => x.number === r.number).length > 1) {
          throw constraint('duplicate key value violates unique constraint "revisions_pkey"');
        }
      }
      for (const r of revisions) {
        revisionRows.push({
          docId: doc.id, number: r.number, content: r.content, savedBy: r.savedBy, kind: r.kind,
          restoredFrom: r.restoredFrom, docVersion: r.docVersion, createdAt: r.createdAt.getTime()
        });
      }
      Object.assign(doc, { content, version: doc.version + 1, updatedAt: at.getTime(), lastSavedBy: savedBy });
      if (revisions.length) {
        const last = revisions[revisions.length - 1];
        Object.assign(doc, { lastRevisionNumber: last.number, lastRevisionAt: last.createdAt.getTime(), lastRevisionVersion: last.docVersion });
      }
      return {
        ...copyDoc(doc),
        lastSavedBy: doc.lastSavedBy,
        lastRevisionNumber: doc.lastRevisionNumber,
        lastRevisionAt: time(doc.lastRevisionAt),
        lastRevisionVersion: doc.lastRevisionVersion
      };
    },

    async changeAccess(id, decide) {
      gate();
      const doc = docs.find((d) => d.id === norm('id', id));
      if (!doc) {
        return null;
      }
      const change = decide(stateOf(doc)); // no await between load, decide and write (the row lock)
      if (change && change.grant) {
        const { userId, level, grantedAt } = change.grant;
        if (!userRows.has(userId)) {
          throw constraint('insert violates foreign key constraint "document_access_user_id_fkey"');
        }
        const existing = grants.find((g) => g.docId === doc.id && g.userId === userId);
        if (existing) {
          Object.assign(existing, { level, grantedAt: grantedAt.getTime() });
        } else {
          grants.push({ docId: doc.id, userId, level, grantedAt: grantedAt.getTime() });
        }
      } else if (change && change.revoke) {
        const i = grants.findIndex((g) => g.docId === doc.id && g.userId === change.revoke);
        if (i >= 0) grants.splice(i, 1);
      }
      return { change: change || null };
    },

    async delete(id) {
      gate();
      const i = docs.findIndex((d) => d.id === norm('id', id));
      if (i < 0) {
        return false;
      }
      removeDoc(i);
      return true;
    },

    async listForUser(userId) {
      gate();
      const shared = new Set(grants.filter((g) => g.userId === userId).map((g) => g.docId));
      return docs
        .map((d, i) => ({ d, i }))
        .filter(({ d }) => d.ownerId === userId || shared.has(d.id))
        .sort((a, b) => b.d.updatedAt - a.d.updatedAt || a.i - b.i)
        .map(({ d }) => ({ id: d.id, title: d.title, updatedAt: new Date(d.updatedAt) }));
    },

    async listAccess(id) {
      gate();
      return grantsOf(norm('id', id)).map((g) => ({ ...g, email: userRows.get(g.userId).email }));
    }
  };

  function grantsOf(docId) {
    return grants
      .filter((g) => g.docId === docId)
      .map((g) => ({ userId: g.userId, level: g.level, grantedAt: new Date(g.grantedAt) }))
      .sort(byGrantOrder);
  }

  function stateOf(doc) {
    return {
      ...copyDoc(doc),
      collaborators: grantsOf(doc.id),
      lastRevisionNumber: doc.lastRevisionNumber,
      lastRevisionAt: time(doc.lastRevisionAt),
      lastRevisionVersion: doc.lastRevisionVersion,
      lastSavedBy: doc.lastSavedBy
    };
  }

  // A document takes its grants and revisions with it (ON DELETE CASCADE).
  function removeDoc(i) {
    const [doc] = docs.splice(i, 1);
    for (let j = grants.length - 1; j >= 0; j--) if (grants[j].docId === doc.id) grants.splice(j, 1);
    for (let j = revisionRows.length - 1; j >= 0; j--) if (revisionRows[j].docId === doc.id) revisionRows.splice(j, 1);
  }

  const revisionOf = (r, withContent) => {
    const out = {
      docId: r.docId, number: r.number, savedBy: r.savedBy, kind: r.kind,
      restoredFrom: r.restoredFrom, docVersion: r.docVersion, createdAt: new Date(r.createdAt)
    };
    if (withContent) out.content = r.content;
    return out;
  };

  storage.revisions = {
    async list(docId) {
      gate();
      return revisionRows
        .filter((r) => r.docId === norm('id', docId))
        .sort((a, b) => b.number - a.number)
        .map((r) => revisionOf(r, false));
    },

    async get(docId, number) {
      gate();
      const r = revisionRows.find((x) => x.docId === norm('id', docId) && x.number === number);
      return r ? revisionOf(r, true) : null;
    }
  };

  const live = (row) => row && row.expiresAt > now();

  storage.sessions = {
    async create({ tokenHash, userId, maxAgeSeconds, workosSessionId }) {
      gate();
      if (sessionRows.has(tokenHash)) {
        throw constraint('duplicate key value violates unique constraint "sessions_pkey"');
      }
      if (!userRows.has(userId)) {
        throw constraint('insert violates foreign key constraint "sessions_user_id_fkey"');
      }
      sessionRows.set(tokenHash, { userId, expiresAt: now() + maxAgeSeconds * 1000, workosSessionId });
    },

    async findLive(tokenHash) {
      gate();
      const row = sessionRows.get(tokenHash);
      return live(row) ? { userId: row.userId } : null;
    },

    async liveTokenHashes(tokenHashes) {
      gate();
      return new Set(tokenHashes.filter((h) => live(sessionRows.get(h))));
    },

    async deleteByTokenHash(tokenHash) {
      gate();
      const row = sessionRows.get(tokenHash);
      if (!row) {
        return null;
      }
      sessionRows.delete(tokenHash);
      return { workosSessionId: row.workosSessionId };
    },

    async deleteExpiredForUser(userId) {
      gate();
      for (const [hash, row] of sessionRows) {
        if (row.userId === userId && !live(row)) {
          sessionRows.delete(hash);
        }
      }
    }
  };

  storage.users = {
    async findByWorkosId(workosUserId) {
      gate();
      for (const row of userRows.values()) {
        if (row.workosUserId === workosUserId) {
          return { id: row.id };
        }
      }
      return null;
    },

    async createIfAbsent({ id, email, workosUserId }) {
      gate();
      if (email !== email.toLowerCase()) {
        throw constraint('new row violates check constraint "users_email_check"');
      }
      for (const row of userRows.values()) {
        if (row.id === id || row.email === email || row.workosUserId === workosUserId) {
          return null; // ON CONFLICT DO NOTHING
        }
      }
      userRows.set(id, { id, email, workosUserId });
      return id;
    },

    async findById(id) {
      gate();
      const row = userRows.get(id);
      return row ? { id: row.id, email: row.email } : null;
    },

    async findByEmail(email) {
      gate();
      const wanted = email.toLowerCase();
      for (const row of userRows.values()) {
        if (row.email === wanted) return { id: row.id, email: row.email };
      }
      return null;
    }
  };

  storage.poolWaiting = () => 0;
  storage.ping = async () => {
    gate();
  };
  storage.close = async () => {};

  return storage;
}

module.exports = { createMemoryStorage, createFakeClock };
