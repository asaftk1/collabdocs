const { ValidationError } = require('../../../infrastructure/errors');
const { route } = require('../middleware/error-mapper');
const { uuidPattern } = require('../../ids');

// Document routes (C1-C5, Phase 4 P4-D7c 7c-1, 7c-2). Every route sits behind the session check, the
// JSON-only check and the body parser (mounted on /api/docs by createApp). Phase 5 (FR2, AC1, P5-D5 W1):
// each handler checks the input format, calls exactly one use case of src/application/ with a plain input,
// and returns its output; it holds no repository and no rule. Every 404 / 403 / domain-rule 400 / 409 /
// 503 at the version limit is a DomainError or ApplicationError, mapped to HTTP by the error mapper.
// Status order: 401 -> 503 -> 401 -> 400 (input format) -> 404 -> 403 -> 400 (domain rule) -> 409 -> 503.

const maxVersion = 2147483647; // input format only: the largest value the version field can carry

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

function registerDocRoutes(app, { application: a }) {
  app.get('/api/docs', route(async (req, res) => {
    res.json(await a.listDocuments({ userId: req.userId }));
  }));

  app.post('/api/docs', route(async (req, res) => {
    res.status(201).json(await a.createDocument({ userId: req.userId, title: req.body && req.body.title }));
  }));

  app.get('/api/docs/:id', checkId, route(async (req, res) => {
    res.json(await a.getDocument({ userId: req.userId, docId: req.params.id }));
  }));

  app.put('/api/docs/:id', checkId, route(async (req, res) => {
    const body = req.body || {};
    if (typeof body.content !== 'string') {
      throw new ValidationError('Content must be a string');
    }
    checkVersion(body.version);
    res.json(await a.saveDocument({ userId: req.userId, docId: req.params.id, content: body.content, version: body.version }));
  }));

  app.delete('/api/docs/:id', checkId, route(async (req, res) => {
    await a.deleteDocument({ userId: req.userId, docId: req.params.id });
    res.status(204).end();
  }));

  // ----- Sharing (P4-D3, P4-D7c 7c-2) -----

  app.get('/api/docs/:id/access/me', checkId, route(async (req, res) => {
    res.json(await a.getMyAccess({ userId: req.userId, docId: req.params.id }));
  }));

  app.get('/api/docs/:id/access', checkId, route(async (req, res) => {
    res.json(await a.listAccess({ userId: req.userId, docId: req.params.id }));
  }));

  app.put('/api/docs/:id/access', checkId, route(async (req, res) => {
    const body = req.body || {};
    if (typeof body.email !== 'string' || body.email.trim() === '') {
      throw new ValidationError('Email is required');
    }
    res.json(await a.shareDocument({ userId: req.userId, docId: req.params.id, email: body.email.trim(), level: body.level }));
  }));

  // Leave: registered before /access/:userId, so "me" is never read as a user id.
  app.delete('/api/docs/:id/access/me', checkId, route(async (req, res) => {
    await a.leaveDocument({ userId: req.userId, docId: req.params.id });
    res.status(204).end();
  }));

  app.delete('/api/docs/:id/access/:userId', checkId, checkUserId, route(async (req, res) => {
    await a.removeCollaborator({ userId: req.userId, docId: req.params.id, targetUserId: req.params.userId });
    res.status(204).end();
  }));

  // ----- Revision history (P4-D4, P4-D7c 7c-2) -----

  app.get('/api/docs/:id/revisions', checkId, route(async (req, res) => {
    res.json(await a.listRevisions({ userId: req.userId, docId: req.params.id }));
  }));

  app.get('/api/docs/:id/revisions/:n', checkId, checkRevisionNumber, route(async (req, res) => {
    res.json(await a.getRevision({ userId: req.userId, docId: req.params.id, number: Number(req.params.n) }));
  }));

  app.post('/api/docs/:id/revisions/:n/restore', checkId, checkRevisionNumber, route(async (req, res) => {
    const body = req.body || {};
    checkVersion(body.version);
    res.json(await a.restoreRevision({ userId: req.userId, docId: req.params.id, number: Number(req.params.n), version: body.version }));
  }));
}

module.exports = { registerDocRoutes };
