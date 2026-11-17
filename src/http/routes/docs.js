const crypto = require('node:crypto');
const { ValidationError, NotFoundError, ConflictError, StorageUnavailableError } = require('../../errors');
const { route } = require('../middleware/error-mapper');
const { sha256 } = require('../middleware/session');

// Document routes (C1-C5). Every route sits behind the session check, the JSON-only check and the body
// parser (mounted on /api/docs by createApp). The ownership rule stays here (P3-B): every call to the
// DocumentRepository carries `ownerId: req.userId` in its condition, so another user's document is
// answered exactly like a missing one, 404 (C3), and never 409.
//
// TEMPORARY (3a-3b): "saved" still uses the raw Socket.IO server, until the RealtimeGateway of 3c.

const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const maxVersion = 2147483647; // Postgres integer upper bound

function toDoc(doc) {
  return {
    id: doc.id,
    title: doc.title,
    content: doc.content,
    version: doc.version,
    createdAt: doc.createdAt.toISOString(),
    updatedAt: doc.updatedAt.toISOString()
  };
}

function checkId(req, res, next) {
  if (!uuidPattern.test(req.params.id)) {
    return next(new ValidationError('Invalid document id'));
  }
  next();
}

function registerDocRoutes(app, { documents, io }) {
  app.get('/api/docs', route(async (req, res) => {
    const list = await documents.list({ ownerId: req.userId });
    res.json(list.map((d) => ({ id: d.id, title: d.title, updatedAt: d.updatedAt.toISOString() })));
  }));

  app.post('/api/docs', route(async (req, res) => {
    const title = req.body && typeof req.body.title === 'string' ? req.body.title.trim() : '';
    if (!title) {
      throw new ValidationError('Title is required');
    }
    const doc = await documents.create({ id: crypto.randomUUID(), title, ownerId: req.userId });
    res.status(201).json(toDoc(doc));
  }));

  app.get('/api/docs/:id', checkId, route(async (req, res) => {
    const doc = await documents.findOne({ id: req.params.id, ownerId: req.userId });
    if (!doc) {
      throw new NotFoundError();
    }
    res.json(toDoc(doc));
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
    const where = { id: req.params.id, ownerId: req.userId };
    // At the integer limit the new version (v + 1) cannot be stored, and Postgres would reject the value
    // even when no row matches. Phase 2 answered as if the write was tried: 404 when missing or someone
    // else's, 409 when the stored version differs, 503 (the overflow) when it is equal. So no write is
    // tried here, only the owner-conditioned read (approved in 3b; a P3-B consequence: the handler owns
    // the version arithmetic).
    if (body.version === maxVersion) {
      const current = await documents.findOne(where);
      if (!current) {
        throw new NotFoundError();
      }
      if (current.version !== maxVersion) {
        throw new ConflictError(current.version);
      }
      throw new StorageUnavailableError(new Error('integer out of range'));
    }
    // One atomic conditional write (P3-B): applies only if the caller owns the document and the stored
    // version matches; the handler passes the new version, the repository sets updatedAt.
    const updated = await documents.updateWhere({ ...where, version: body.version }, { content: body.content, version: body.version + 1 });
    if (updated) {
      const doc = toDoc(updated);
      // P2-D3b: peers learn the stored version and the hash of its content (they adopt it only under R6).
      io().to('doc:' + doc.id).emit('saved', { docId: doc.id, version: doc.version, hash: sha256(doc.content) });
      return res.json(doc);
    }
    // Not updated: a second read, with the same owner condition, tells "missing or someone else's" (404,
    // C3) from "mine with a stale version" (409). Answering 409 directly would reveal that another user's
    // document exists.
    const current = await documents.findOne(where);
    if (!current) {
      throw new NotFoundError();
    }
    throw new ConflictError(current.version);
  }));

  app.delete('/api/docs/:id', checkId, route(async (req, res) => {
    const deleted = await documents.deleteWhere({ id: req.params.id, ownerId: req.userId });
    if (deleted === 0) {
      throw new NotFoundError();
    }
    res.status(204).end();
  }));
}

module.exports = { registerDocRoutes, uuidPattern };
