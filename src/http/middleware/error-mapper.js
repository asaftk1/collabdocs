const { AppError, StorageUnavailableError } = require('../../errors');

// Unexpected errors keep the two Phase 2 paths (P3-D3, 3b-A):
// 1. route(): an unknown rejection inside an async route handler is storage trouble -> StorageUnavailableError
//    (503 "Storage unavailable", app_errors_total{kind="storage"}), as the Phase 2 handle() did;
// 2. errorMapper(): anything else unknown that reaches it -> 500 "Internal error" (kind="unhandled").

// Wraps an async route handler: typed errors pass through unchanged, anything else becomes storage trouble.
function route(fn) {
  return (req, res, next) => {
    Promise.resolve(fn(req, res)).catch((err) => {
      next(err instanceof AppError ? err : new StorageUnavailableError(err));
    });
  };
}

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
