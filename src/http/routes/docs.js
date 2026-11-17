const crypto = require('node:crypto');
const { ValidationError, NotFoundError, ConflictError } = require('../../errors');
const { route } = require('../middleware/error-mapper');
const { sha256 } = require('../middleware/session');

// Document routes (C1-C5). Every route sits behind the session check, the JSON-only check and the body
// parser (mounted on /api/docs by createApp). The ownership rule stays here: another user's document is
// answered exactly like a missing one, 404 (C3).
//
// TEMPORARY (3a): the handlers still use the raw pg pool (until 3b, DocumentRepository) and the raw
// Socket.IO server for "saved" (until 3c, RealtimeGateway).

const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const maxVersion = 2147483647; // Postgres integer upper bound

function toDoc(row) {
  return {
    id: row.id,
    title: row.title,
    content: row.content,
    version: row.version,
    createdAt: row.created_at.toISOString(),
    updatedAt: row.updated_at.toISOString()
  };
}

function checkId(req, res, next) {
  if (!uuidPattern.test(req.params.id)) {
    return next(new ValidationError('Invalid document id'));
  }
  next();
}

function registerDocRoutes(app, { pool, io }) {
  app.get('/api/docs', route(async (req, res) => {
    const { rows } = await pool.query(
      'SELECT id, title, updated_at FROM documents WHERE owner_id = $1 ORDER BY updated_at DESC',
      [req.userId]
    );
    res.json(rows.map((r) => ({ id: r.id, title: r.title, updatedAt: r.updated_at.toISOString() })));
  }));

  app.post('/api/docs', route(async (req, res) => {
    const title = req.body && typeof req.body.title === 'string' ? req.body.title.trim() : '';
    if (!title) {
      throw new ValidationError('Title is required');
    }
    const { rows } = await pool.query(
      'INSERT INTO documents (id, title, owner_id) VALUES ($1, $2, $3) RETURNING *',
      [crypto.randomUUID(), title, req.userId]
    );
    res.status(201).json(toDoc(rows[0]));
  }));

  app.get('/api/docs/:id', checkId, route(async (req, res) => {
    const { rows } = await pool.query('SELECT * FROM documents WHERE id = $1 AND owner_id = $2', [
      req.params.id,
      req.userId
    ]);
    if (rows.length === 0) {
      throw new NotFoundError();
    }
    res.json(toDoc(rows[0]));
  }));

  app.put('/api/docs/:id', checkId, route(async (req, res) => {
    const body = req.body || {};
    if (typeof body.content !== 'string') {
      throw new ValidationError('Content must be a string');
    }
    if (body.version === undefined || body.version === null) {
      throw new ValidationError('Version is required');
    }
    if (!Number.isInteger(body.version) || body.version < 1 || body.version > maxVersion) {
      throw new ValidationError('Version must be a positive integer');
    }
    // One atomic conditional write: applies only if the caller owns the document and the stored
    // version matches (D2b, FR2).
    const updated = await pool.query(
      'UPDATE documents SET content = $1, version = version + 1, updated_at = now() ' +
        'WHERE id = $2 AND owner_id = $3 AND version = $4 RETURNING *',
      [body.content, req.params.id, req.userId, body.version]
    );
    if (updated.rows.length === 1) {
      const doc = toDoc(updated.rows[0]);
      // P2-D3b: peers learn the stored version and the hash of its content (they adopt it only under R6).
      io().to('doc:' + doc.id).emit('saved', { docId: doc.id, version: doc.version, hash: sha256(doc.content) });
      return res.json(doc);
    }
    // Not updated: a second read tells "missing or someone else's" (404) from a version mismatch (409).
    const current = await pool.query('SELECT version FROM documents WHERE id = $1 AND owner_id = $2', [
      req.params.id,
      req.userId
    ]);
    if (current.rows.length === 0) {
      throw new NotFoundError();
    }
    throw new ConflictError(current.rows[0].version);
  }));

  app.delete('/api/docs/:id', checkId, route(async (req, res) => {
    const deleted = await pool.query('DELETE FROM documents WHERE id = $1 AND owner_id = $2', [
      req.params.id,
      req.userId
    ]);
    if (deleted.rowCount === 0) {
      throw new NotFoundError();
    }
    res.status(204).end();
  }));
}

module.exports = { registerDocRoutes, uuidPattern };
