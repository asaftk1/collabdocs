const { AppError, NotFoundError, ConflictError, StorageUnavailableError } = require('../../../infrastructure/errors');
const { DomainError } = require('../../../domain/errors');
const { ApplicationError } = require('../../../application/errors');

// Unexpected errors keep the two Phase 2 paths (P3-D3, 3b-A):
// 1. route(): an unknown rejection inside an async route handler is storage trouble -> StorageUnavailableError
//    (503 "Storage unavailable", app_errors_total{kind="storage"}), as the Phase 2 handle() did;
// 2. errorMapper(): anything else unknown that reaches it -> 500 "Internal error" (kind="unhandled").

// Wraps an async route handler: typed errors (the domain's errors since Phase 4, the application's since
// Phase 5, P5-D3 amendment B1) pass through unchanged, anything else becomes storage trouble.
function route(fn) {
  return (req, res, next) => {
    Promise.resolve(fn(req, res)).catch((err) => {
      next(err instanceof AppError || err instanceof DomainError || err instanceof ApplicationError ? err : new StorageUnavailableError(err));
    });
  };
}

// Phase 4 (P4-D7c 7c-3, 7c-4): the one table from domain error codes to HTTP. Existing bodies stay
// byte-identical (404, 409, the 503 at the version limit); every other code is a domain-rule 400 with the
// domain's message. invalid_stored_state is ours, not the client's: 500, logged with the document id and
// counted as kind="invariant".
const domainStatus = {
  not_member: () => new NotFoundError(),
  forbidden: () => new AppError(403, { error: 'Forbidden' }),
  // No saveConflict here: U4 and U13 turn stale_version into the application conflict first (M1 lives there).
  stale_version: (err) => new ConflictError(err.details.currentVersion),
  limit_reached: () => new StorageUnavailableError(new Error('integer out of range'))
};

function fromDomain(err, req, reqLog) {
  if (err.code === 'invalid_stored_state') {
    // The mapper runs at app level (no route params): the path carries the document id.
    reqLog.error('stored document breaks an invariant: ' + req.originalUrl.split('?')[0], err, 'invariant');
    return new AppError(500, { error: 'Internal error' });
  }
  return domainStatus[err.code] ? domainStatus[err.code](err) : new AppError(400, { error: err.message });
}

// Phase 5 (P5-D3): the application's codes, in the same table style. A conflict that carries `shared`
// (only SaveDocument, U4) feeds the conflict metric through res.locals (M1); a restore's does not.
const applicationStatus = {
  not_found: () => new NotFoundError(),
  revision_not_found: () => new AppError(404, { error: 'Revision not found' }),
  conflict: (err, res) => {
    if (err.details.shared !== undefined) {
      res.locals.saveConflict = { shared: err.details.shared };
    }
    return new ConflictError(err.details.currentVersion);
  }
};

// Body-parser errors: a plain JSON 400/413, never an HTML page with a stack trace.
function bodyParserError(err) {
  if (err.type === 'entity.parse.failed') {
    return new AppError(400, { error: 'Invalid JSON body' });
  }
  if (err.type === 'entity.too.large') {
    return new AppError(413, { error: 'Request body too large' });
  }
  return null;
}

// Pipeline step 6 (last): typed errors to today's exact status and body.
function errorMapper({ log }) {
  // eslint-disable-next-line no-unused-vars
  return (err, req, res, next) => {
    const reqLog = res.locals.log || log;
    if (err instanceof DomainError) {
      err = fromDomain(err, req, reqLog);
    } else if (err instanceof ApplicationError) {
      err = applicationStatus[err.code](err, res);
    }
    if (err instanceof StorageUnavailableError) {
      // Logged and counted even when the answer was already sent, as in Phase 2.
      // The cause is what the handler rejected with (as Phase 2 logged it), never our wrapper.
      reqLog.error('storage error', err.cause, 'storage');
      if (!res.headersSent) {
        res.status(err.status).json(err.body);
      }
      return;
    }
    if (res.headersSent) {
      return next(err);
    }
    const mapped = err instanceof AppError ? err : bodyParserError(err);
    if (mapped) {
      return res.status(mapped.status).json(mapped.body);
    }
    reqLog.error('unhandled error', err, 'unhandled');
    res.status(500).json({ error: 'Internal error' });
  };
}

module.exports = { route, errorMapper };
