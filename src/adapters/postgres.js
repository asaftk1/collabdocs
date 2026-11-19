// Storage adapter for PostgreSQL (P3-D2, 2A-S): implements DocumentRepository, SessionRepository and
// UserRepository (src/ports/storage.js) on one pg Pool. This is the only file of the app that imports pg
// (AC5; scripts/init-schema.js is a separate process, P3-D1).
// Every driver error becomes StorageUnavailableError, with the driver error kept as its cause.
const { Pool } = require('pg');
const { StorageUnavailableError } = require('../errors');

// Allowed condition fields (equality only, P3-B) and the values updateWhere may set, as column names.
const documentWhere = { id: 'id', ownerId: 'owner_id', version: 'version' };
const documentValues = { content: 'content', version: 'version' };

// Builds "col1 = $n AND col2 = $n+1" from a condition. An empty condition, an unknown field or an
// undefined value is a programming error (P3-B): it throws a plain Error, never a 400.
function compile(where, allowed, params, what) {
  const keys = Object.keys(where || {});
  if (keys.length === 0) {
    throw new Error('empty ' + what);
  }
  return keys.map((key) => {
    if (!Object.prototype.hasOwnProperty.call(allowed, key)) {
      throw new Error('unknown ' + what + ' field: ' + key);
    }
    if (where[key] === undefined) {
      throw new Error('undefined value in ' + what + ': ' + key);
    }
    params.push(where[key]);
    return allowed[key] + ' = $' + params.length;
  });
}

function toDocument(row) {
  return {
    id: row.id,
    title: row.title,
    content: row.content,
    version: row.version,
    ownerId: row.owner_id,
    createdAt: row.created_at,
    updatedAt: row.updated_at
  };
}

// Phase 4: the plain state Document.load() takes (src/ports/storage.js DocumentState). grants come from
// json_agg, so their times arrive as text.
function toState(row, grants) {
  return {
    id: row.id,
    title: row.title,
    ownerId: row.owner_id,
    content: row.content,
    version: row.version,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    collaborators: grants.map((g) => ({ userId: g.userId, level: g.level, grantedAt: new Date(g.grantedAt) })),
    lastRevisionNumber: row.last_revision_number,
    lastRevisionAt: row.last_revision_at,
    lastRevisionVersion: row.last_revision_version,
    lastSavedBy: row.last_saved_by
  };
}

function toRevision(row) {
  const revision = {
    docId: row.document_id,
    number: row.number,
    savedBy: row.saved_by,
    kind: row.kind,
    restoredFrom: row.restored_from,
    docVersion: row.doc_version,
    createdAt: row.created_at
  };
  if (row.content !== undefined) revision.content = row.content;
  return revision;
}

const grantsOf = (alias) =>
  "COALESCE((SELECT json_agg(json_build_object('userId', a.user_id, 'level', a.level, 'grantedAt', a.granted_at) " +
  'ORDER BY a.granted_at, a.user_id) FROM document_access a WHERE a.document_id = ' + alias + ".id), '[]') AS grants";

// The one-statement save (P4-D7b 7b-4): the conditional UPDATE, then the revision rows only from the updated
// row. A version mismatch updates nothing, so nothing is inserted. RETURNING gives the new values.
const saveSql = `
WITH upd AS (
  UPDATE documents SET
    content = $3, version = version + 1, updated_at = $5, last_saved_by = $4,
    last_revision_number = COALESCE($6::integer, last_revision_number),
    last_revision_at = CASE WHEN $6::integer IS NULL THEN last_revision_at ELSE $7::timestamptz END,
    last_revision_version = CASE WHEN $6::integer IS NULL THEN last_revision_version ELSE $8::integer END
  WHERE id = $1 AND version = $2
  RETURNING *
), ins AS (
  INSERT INTO revisions (document_id, number, content, saved_by, kind, restored_from, doc_version, created_at)
  SELECT upd.id, r.number, r.content, r.saved_by, r.kind, r.restored_from, r.doc_version, r.created_at
  FROM upd, unnest($9::integer[], $10::text[], $11::uuid[], $12::text[], $13::integer[], $14::integer[], $15::timestamptz[])
    AS r(number, content, saved_by, kind, restored_from, doc_version, created_at)
)
SELECT * FROM upd`;

// options: { connectionString, onIdleError(err) }
function createPostgresStorage({ connectionString, onIdleError }) {
  // 20 per replica (P4-D7b 7b-5): replicas x pool + about 10 reserved <= max_connections (README).
  const pool = new Pool({ connectionString, max: 20, connectionTimeoutMillis: 2000 });
  pool.on('error', (err) => onIdleError(err));

  async function query(sql, params) {
    try {
      return await pool.query(sql, params);
    } catch (err) {
      throw new StorageUnavailableError(err);
    }
  }

  const documents = {
    async list(where) {
      const params = [];
      const clauses = compile(where, documentWhere, params, 'condition');
      const { rows } = await query(
        'SELECT id, title, updated_at FROM documents WHERE ' + clauses.join(' AND ') + ' ORDER BY updated_at DESC',
        params
      );
      return rows.map((r) => ({ id: r.id, title: r.title, updatedAt: r.updated_at }));
    },

    // Every stored time is the app's (point 6, 2026-11-19); without `now` (the Phase 3 handler until 4c)
    // this process's clock is used, never the database's now().
    async create({ id, title, ownerId, now = new Date() }) {
      const { rows } = await query(
        'INSERT INTO documents (id, title, owner_id, created_at, updated_at, last_saved_by) VALUES ($1, $2, $3, $4, $4, $3) RETURNING *',
        [id, title, ownerId, now]
      );
      return toDocument(rows[0]);
    },

    async findOne(where) {
      const params = [];
      const clauses = compile(where, documentWhere, params, 'condition');
      const { rows } = await query('SELECT * FROM documents WHERE ' + clauses.join(' AND '), params);
      return rows.length ? toDocument(rows[0]) : null;
    },

    // One atomic conditional write (UPDATE ... WHERE <condition>): the PUT's version/409 mechanism.
    async updateWhere(where, values) {
      const params = [];
      const sets = compile(values, documentValues, params, 'update');
      const clauses = compile(where, documentWhere, params, 'condition');
      const { rows } = await query(
        'UPDATE documents SET ' + sets.join(', ') + ', updated_at = $' + (params.length + 1) + ' WHERE ' + clauses.join(' AND ') + ' RETURNING *',
        [...params, new Date()]
      );
      return rows.length ? toDocument(rows[0]) : null;
    },

    async deleteWhere(where) {
      const params = [];
      const clauses = compile(where, documentWhere, params, 'condition');
      const result = await query('DELETE FROM documents WHERE ' + clauses.join(' AND '), params);
      return result.rowCount;
    },

    // ----- Phase 4 (P4-D7b 7b-1): plain-data methods -----

    async load(id) {
      const { rows } = await query('SELECT d.*, ' + grantsOf('d') + ' FROM documents d WHERE d.id = $1', [id]);
      return rows.length ? toState(rows[0], rows[0].grants) : null;
    },

    async saveContent({ id, expectedVersion, content, savedBy, now, revisions }) {
      const last = revisions.length ? revisions[revisions.length - 1] : null;
      const column = (key) => revisions.map((r) => r[key]);
      const { rows } = await query(saveSql, [
        id, expectedVersion, content, savedBy, now,
        last && last.number, last && last.createdAt, last && last.docVersion,
        column('number'), column('content'), column('savedBy'), column('kind'), column('restoredFrom'),
        column('docVersion'), column('createdAt')
      ]);
      if (!rows.length) return null;
      const row = rows[0];
      return {
        ...toDocument(row),
        lastSavedBy: row.last_saved_by,
        lastRevisionNumber: row.last_revision_number,
        lastRevisionAt: row.last_revision_at,
        lastRevisionVersion: row.last_revision_version
      };
    },

    // P4-D5 5c (i): grant changes are serialized by a row lock; decide() re-checks the rules under it.
    async changeAccess(id, decide) {
      let client;
      try {
        client = await pool.connect();
      } catch (err) {
        throw new StorageUnavailableError(err);
      }
      // Errors of the storage become StorageUnavailableError; an error thrown by decide() passes unchanged.
      const sql = async (text, params) => {
        try {
          return await client.query(text, params);
        } catch (err) {
          throw new StorageUnavailableError(err);
        }
      };
      let broken = null;
      try {
        await sql('BEGIN');
        const { rows } = await sql('SELECT * FROM documents WHERE id = $1 FOR UPDATE', [id]);
        if (!rows.length) {
          await sql('ROLLBACK');
          return null;
        }
        const grants = await sql(
          'SELECT user_id, level, granted_at FROM document_access WHERE document_id = $1 ORDER BY granted_at, user_id',
          [id]
        );
        const state = toState(rows[0], grants.rows.map((g) => ({ userId: g.user_id, level: g.level, grantedAt: g.granted_at })));
        const change = decide(state);
        if (change && change.grant) {
          const { userId, level, grantedAt } = change.grant;
          await sql(
            'INSERT INTO document_access (document_id, user_id, level, granted_at) VALUES ($1, $2, $3, $4) ' +
              'ON CONFLICT (document_id, user_id) DO UPDATE SET level = EXCLUDED.level, granted_at = EXCLUDED.granted_at',
            [id, userId, level, grantedAt]
          );
        } else if (change && change.revoke) {
          await sql('DELETE FROM document_access WHERE document_id = $1 AND user_id = $2', [id, change.revoke]);
        }
        await sql('COMMIT');
        return { change: change || null };
      } catch (err) {
        try {
          await client.query('ROLLBACK');
        } catch (rollbackErr) {
          broken = rollbackErr; // the connection is unusable: drop it instead of returning it to the pool
        }
        throw err;
      } finally {
        client.release(broken || undefined);
      }
    },

    async delete(id) {
      const result = await query('DELETE FROM documents WHERE id = $1', [id]);
      return result.rowCount > 0;
    },

    // P4-D7b 7b-2 (L1): the second copy of the read rule ("owner or has a grant"); the contract test
    // compares it with the domain's canRead.
    async listForUser(userId) {
      const { rows } = await query(
        'SELECT id, title, updated_at FROM documents WHERE owner_id = $1 ' +
          'OR id IN (SELECT document_id FROM document_access WHERE user_id = $1) ORDER BY updated_at DESC',
        [userId]
      );
      return rows.map((r) => ({ id: r.id, title: r.title, updatedAt: r.updated_at }));
    },

    async listAccess(id) {
      const { rows } = await query(
        'SELECT a.user_id, u.email, a.level, a.granted_at FROM document_access a JOIN users u ON u.id = a.user_id ' +
          'WHERE a.document_id = $1 ORDER BY a.granted_at, a.user_id',
        [id]
      );
      return rows.map((r) => ({ userId: r.user_id, email: r.email, level: r.level, grantedAt: r.granted_at }));
    }
  };

  const revisions = {
    async list(docId) {
      const { rows } = await query(
        'SELECT document_id, number, saved_by, kind, restored_from, doc_version, created_at FROM revisions ' +
          'WHERE document_id = $1 ORDER BY number DESC',
        [docId]
      );
      return rows.map(toRevision);
    },

    async get(docId, number) {
      const { rows } = await query('SELECT * FROM revisions WHERE document_id = $1 AND number = $2', [docId, number]);
      return rows.length ? toRevision(rows[0]) : null;
    }
  };

  const sessions = {
    async create({ tokenHash, userId, maxAgeSeconds, workosSessionId }) {
      await query(
        'INSERT INTO sessions (token_hash, user_id, expires_at, workos_session_id) ' +
          'VALUES ($1, $2, now() + make_interval(secs => $3), $4)',
        [tokenHash, userId, maxAgeSeconds, workosSessionId]
      );
    },

    async findLive(tokenHash) {
      const { rows } = await query('SELECT user_id FROM sessions WHERE token_hash = $1 AND expires_at > now()', [tokenHash]);
      return rows.length ? { userId: rows[0].user_id } : null;
    },

    // The session sweep's single bulk lookup.
    async liveTokenHashes(tokenHashes) {
      const { rows } = await query('SELECT token_hash FROM sessions WHERE token_hash = ANY($1) AND expires_at > now()', [
        tokenHashes
      ]);
      return new Set(rows.map((r) => r.token_hash));
    },

    async deleteByTokenHash(tokenHash) {
      const { rows } = await query('DELETE FROM sessions WHERE token_hash = $1 RETURNING workos_session_id', [tokenHash]);
      return rows.length ? { workosSessionId: rows[0].workos_session_id } : null;
    },

    async deleteExpiredForUser(userId) {
      await query('DELETE FROM sessions WHERE user_id = $1 AND expires_at <= now()', [userId]);
    }
  };

  const users = {
    async findByWorkosId(workosUserId) {
      const { rows } = await query('SELECT id FROM users WHERE workos_user_id = $1', [workosUserId]);
      return rows.length ? { id: rows[0].id } : null;
    },

    async createIfAbsent({ id, email, workosUserId }) {
      const { rows } = await query(
        'INSERT INTO users (id, email, workos_user_id) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING RETURNING id',
        [id, email, workosUserId]
      );
      return rows.length ? rows[0].id : null;
    },

    async findById(id) {
      const { rows } = await query('SELECT id, email FROM users WHERE id = $1', [id]);
      return rows.length ? { id: rows[0].id, email: rows[0].email } : null;
    },

    async findByEmail(email) {
      const { rows } = await query('SELECT id, email FROM users WHERE email = lower($1)', [email]);
      return rows.length ? { id: rows[0].id, email: rows[0].email } : null;
    }
  };

  return {
    documents,
    sessions,
    users,
    revisions,
    poolWaiting: () => pool.waitingCount,
    async ping() {
      await query('SELECT 1');
    },
    close() {
      return pool.end();
    }
  };
}

module.exports = { createPostgresStorage };
