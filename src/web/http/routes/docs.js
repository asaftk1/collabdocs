const crypto = require('node:crypto');
const { AppError, ValidationError, NotFoundError, ConflictError } = require('../../../infrastructure/errors');
const { route } = require('../middleware/error-mapper');
const { sha256 } = require('../middleware/session');
const { uuidPattern } = require('../../ids');
const { Document } = require('../../../domain/document');
const { Revision } = require('../../../domain/revision');

// Document routes (C1-C5, Phase 4 P4-D7c 7c-1, 7c-2). Every route sits behind the session check, the
// JSON-only check and the body parser (mounted on /api/docs by createApp). The handlers hold no business
// rule (FR1, FR4, AC3): they check the input format, load plain data, build the Document, ask the domain,
// and write plain data back. Who may do what, and every 404 / 403 / domain-rule 400 / 409 / 503 at the
// version limit, comes from the domain as a DomainError, mapped to HTTP by the error mapper (7c-3).
// Status order: 401 -> 503 -> 401 -> 400 (input format) -> 404 -> 403 -> 400 (domain rule) -> 409 -> 503.

const maxVersion = 2147483647; // input format only: the largest value the version field can carry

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

function checkRevisionNumber(req, res, next) {
  const n = Number(req.params.n);
  if (!/^[1-9][0-9]{0,9}$/.test(req.params.n) || n > maxVersion) {
    return next(new ValidationError('Invalid revision number'));
  }
  next();
}

function checkUserId(req, res, next) {
  if (!uuidPattern.test(req.params.userId)) {
    return next(new ValidationError('Invalid user id'));
  }
  next();
}

// The PUT texts (Phase 2), shared by the restore body.
function checkVersion(version) {
  if (version === undefined || version === null) {
    throw new ValidationError('Version is required');
  }
  if (!Number.isInteger(version) || version < 1 || version > maxVersion) {
    throw new ValidationError('Version must be a positive integer');
  }
}

const plain = (revision) => ({ ...revision });
const revisionSummary = (r, userId) => ({
  number: r.number,
  kind: r.kind,
  restoredFrom: r.restoredFrom,
  docVersion: r.docVersion,
  createdAt: r.createdAt.toISOString(),
  byMe: r.savedBy === userId // no emails or names in history (P4-D7c 7c-2)
});

function registerDocRoutes(app, { documents, revisions, users, realtime, now }) {
  async function loadDocument(id) {
    const state = await documents.load(id);
    if (!state) {
      throw new NotFoundError();
    }
    return Document.load(state);
  }

  // A write that found another version (or no document) after the domain accepted it: the domain is asked
  // again on the fresh state, so a member removed meanwhile gets 404 (C3) and a lowered one 403; otherwise
  // 409 with the stored version (P2-D3b). 4c reviewer finding 2.
  async function afterLostWrite(id, userId, action, res, countConflict) {
    const state = await documents.load(id);
    if (!state) {
      throw new NotFoundError();
    }
    Document.load(state).assertCan(userId, action);
    if (countConflict) {
      res.locals.saveConflict = { shared: state.collaborators.length > 0 };
    }
    throw new ConflictError(state.version);
  }

  app.get('/api/docs', route(async (req, res) => {
    const list = await documents.listForUser(req.userId);
    res.json(list.map((d) => ({ id: d.id, title: d.title, updatedAt: d.updatedAt.toISOString() })));
  }));

  app.post('/api/docs', route(async (req, res) => {
    const doc = Document.create({ id: crypto.randomUUID(), title: req.body && req.body.title, creatorId: req.userId, now: now() });
    const created = await documents.create({ ...doc.toRecord(), now: doc.createdAt });
    res.status(201).json(toDoc(created));
  }));

  app.get('/api/docs/:id', checkId, route(async (req, res) => {
    const doc = await loadDocument(req.params.id);
    doc.assertCan(req.userId, 'read');
    res.json(toDoc(doc));
  }));

  app.put('/api/docs/:id', checkId, route(async (req, res) => {
    const body = req.body || {};
    if (typeof body.content !== 'string') {
      throw new ValidationError('Content must be a string');
    }
    checkVersion(body.version);
    const doc = await loadDocument(req.params.id);
    const at = now();
    let rows;
    try {
      rows = doc.save(req.userId, body.content, body.version, at);
    } catch (err) {
      // The CRDT trigger (P4-D4 4e): count 409s on shared and unshared documents (4c point 3).
      if (err.code === 'stale_version') {
        res.locals.saveConflict = { shared: doc.collaborators.length > 0 };
      }
      throw err;
    }
    const saved = await documents.saveContent({
      id: doc.id, expectedVersion: body.version, content: body.content, savedBy: req.userId, now: at, revisions: rows.map(plain)
    });
    if (!saved) {
      return afterLostWrite(doc.id, req.userId, 'edit', res, true);
    }
    const out = toDoc(saved);
    // P2-D3b: peers learn the stored version and the hash of its content (they adopt it only under R6).
    // Not awaited: the answer never waits for real-time delivery. The payload stays exactly as in Phase 2.
    realtime.broadcastToDoc(out.id, 'saved', { docId: out.id, version: out.version, hash: sha256(out.content) });
    res.json(out);
  }));

  app.delete('/api/docs/:id', checkId, route(async (req, res) => {
    const doc = await loadDocument(req.params.id);
    doc.delete(req.userId, now());
    // Two deletes racing past the load: the loser finds nothing and gets 404, as in Phase 3 (finding 5).
    if (!(await documents.delete(doc.id))) {
      throw new NotFoundError();
    }
    realtime.disconnectFromDoc(doc.id); // everyone's sockets on it (P4-D7c 7c-6); their rejoin gets not_found
    res.status(204).end();
  }));

  // ----- Sharing (P4-D3, P4-D7c 7c-2) -----

  app.get('/api/docs/:id/access/me', checkId, route(async (req, res) => {
    const doc = await loadDocument(req.params.id);
    doc.assertCan(req.userId, 'read');
    res.json({ level: doc.levelOf(req.userId) });
  }));

  app.get('/api/docs/:id/access', checkId, route(async (req, res) => {
    const doc = await loadDocument(req.params.id);
    doc.assertCan(req.userId, 'viewAccess');
    const list = await documents.listAccess(doc.id);
    res.json(list.map((g) => ({ userId: g.userId, email: g.email, level: g.level, grantedAt: g.grantedAt.toISOString() })));
  }));

  app.put('/api/docs/:id/access', checkId, route(async (req, res) => {
    const body = req.body || {};
    if (typeof body.email !== 'string' || body.email.trim() === '') {
      throw new ValidationError('Email is required');
    }
    // Looked up first; the domain answers 404 / 403 before it uses the result (no_account), so only the
    // owner learns whether the email has an account (P4-D7c 7c-2).
    const target = await users.findByEmail(body.email.trim());
    const at = now();
    let entry = null;
    let levelChanged = false;
    const result = await documents.changeAccess(req.params.id, (state) => {
      const doc = Document.load(state);
      const before = target ? doc.levelOf(target.id) : null;
      const grant = doc.share(req.userId, target ? target.id : null, body.level, at);
      entry = grant || doc.collaborators.find((c) => c.userId === target.id);
      levelChanged = Boolean(grant) && before !== null;
      return grant ? { grant } : null;
    });
    if (!result) {
      throw new NotFoundError();
    }
    if (levelChanged) {
      // A level change (lowered or raised): the member's sockets rejoin and get the new edit right (7c-6).
      realtime.disconnectFromDoc(req.params.id.toLowerCase(), entry.userId);
    }
    res.json({ userId: entry.userId, email: target.email, level: entry.level, grantedAt: entry.grantedAt.toISOString() });
  }));

  // Leave: registered before /access/:userId, so "me" is never read as a user id.
  app.delete('/api/docs/:id/access/me', checkId, route(async (req, res) => {
    const at = now();
    const result = await documents.changeAccess(req.params.id, (state) =>
      Document.load(state).leave(req.userId, at) ? { revoke: req.userId } : null
    );
    if (!result) {
      throw new NotFoundError();
    }
    realtime.disconnectFromDoc(req.params.id.toLowerCase(), req.userId); // the leaver's other tabs (7c-6)
    res.status(204).end();
  }));

  app.delete('/api/docs/:id/access/:userId', checkId, checkUserId, route(async (req, res) => {
    const at = now();
    const target = req.params.userId.toLowerCase();
    const result = await documents.changeAccess(req.params.id, (state) =>
      Document.load(state).unshare(req.userId, target, at) ? { revoke: target } : null
    );
    if (!result) {
      throw new NotFoundError();
    }
    if (result.change) {
      realtime.disconnectFromDoc(req.params.id.toLowerCase(), target); // the removed member's sockets (7c-6)
    }
    res.status(204).end();
  }));

  // ----- Revision history (P4-D4, P4-D7c 7c-2) -----

  app.get('/api/docs/:id/revisions', checkId, route(async (req, res) => {
    const doc = await loadDocument(req.params.id);
    doc.assertCan(req.userId, 'history');
    const list = await revisions.list(doc.id);
    res.json(list.map((r) => revisionSummary(r, req.userId)));
  }));

  app.get('/api/docs/:id/revisions/:n', checkId, checkRevisionNumber, route(async (req, res) => {
    const doc = await loadDocument(req.params.id);
    doc.assertCan(req.userId, 'history');
    const r = await revisions.get(doc.id, Number(req.params.n));
    if (!r) {
      throw new AppError(404, { error: 'Revision not found' });
    }
    res.json({ ...revisionSummary(r, req.userId), content: r.content });
  }));

  app.post('/api/docs/:id/revisions/:n/restore', checkId, checkRevisionNumber, route(async (req, res) => {
    const body = req.body || {};
    checkVersion(body.version);
    const doc = await loadDocument(req.params.id);
    // Asked before revision n is fetched (4a reviewer finding 7): a Viewer gets 403 and a non-member 404,
    // whether or not revision n exists.
    doc.assertCan(req.userId, 'restore');
    const row = await revisions.get(doc.id, Number(req.params.n));
    if (!row) {
      throw new AppError(404, { error: 'Revision not found' });
    }
    const at = now();
    const rows = doc.restore(req.userId, new Revision(row), body.version, at);
    const saved = await documents.saveContent({
      id: doc.id, expectedVersion: body.version, content: doc.content, savedBy: req.userId, now: at, revisions: rows.map(plain)
    });
    if (!saved) {
      return afterLostWrite(doc.id, req.userId, 'restore', res, false);
    }
    const out = toDoc(saved);
    // P4-D7d 7d-6 (alpha): a restore's "saved" carries restored: true, so other clean tabs re-read (R6b).
    realtime.broadcastToDoc(out.id, 'saved', { docId: out.id, version: out.version, hash: sha256(out.content), restored: true });
    res.json(out);
  }));
}

module.exports = { registerDocRoutes };
