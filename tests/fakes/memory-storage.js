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
const copyDoc = (d) => ({ ...d, createdAt: new Date(d.createdAt), updatedAt: new Date(d.updatedAt) });
const constraint = (message) => new StorageUnavailableError(new Error(message));

function createMemoryStorage({ clock = { now: () => Date.now() } } = {}) {
  const docs = []; // insertion order is kept (ties in updatedAt then keep it)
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

    async create({ id, title, ownerId }) {
      gate();
      id = norm('id', id);
      ownerId = norm('ownerId', ownerId);
      if (docs.some((d) => d.id === id)) {
        throw constraint('duplicate key value violates unique constraint "documents_pkey"');
      }
      if (!userRows.has(ownerId)) {
        throw constraint('insert violates foreign key constraint "documents_owner_id_fkey"');
      }
      const t = now();
      const doc = { id, title, content: '', version: 1, ownerId, createdAt: t, updatedAt: t };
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
          docs.splice(i, 1);
          count++;
        }
      }
      return count;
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
    }
  };

  storage.ping = async () => {
    gate();
  };
  storage.close = async () => {};

  return storage;
}

module.exports = { createMemoryStorage, createFakeClock };
