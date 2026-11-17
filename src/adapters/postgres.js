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

// options: { connectionString, onIdleError(err) }
function createPostgresStorage({ connectionString, onIdleError }) {
  const pool = new Pool({ connectionString, max: 10, connectionTimeoutMillis: 2000 });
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

    async create({ id, title, ownerId }) {
      const { rows } = await query('INSERT INTO documents (id, title, owner_id) VALUES ($1, $2, $3) RETURNING *', [
        id,
        title,
        ownerId
      ]);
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
        'UPDATE documents SET ' + sets.join(', ') + ', updated_at = now() WHERE ' + clauses.join(' AND ') + ' RETURNING *',
        params
      );
      return rows.length ? toDocument(rows[0]) : null;
    },

    async deleteWhere(where) {
      const params = [];
      const clauses = compile(where, documentWhere, params, 'condition');
      const result = await query('DELETE FROM documents WHERE ' + clauses.join(' AND '), params);
      return result.rowCount;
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
    }
  };

  return {
    documents,
    sessions,
    users,
    async ping() {
      await query('SELECT 1');
    },
    close() {
      return pool.end();
    }
  };
}

module.exports = { createPostgresStorage };
