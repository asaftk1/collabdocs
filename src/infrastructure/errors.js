// Error types of the web layer (P3-D3, 3a-A). Route handlers and middleware throw them (or pass them to
// next()); the error mapper (src/web/http/middleware/error-mapper.js) turns each one into its HTTP answer.
// Every type maps to the exact status and body the API answered in Phase 2 (C1-C14 unchanged).
// There is no ForbiddenError: another user's document is answered like a missing one, 404 (C3).

// Base type: a status and the JSON body to send. Used directly for 415 and the body parser's 400/413.
class AppError extends Error {
  constructor(status, body, message) {
    super(message || body.error);
    this.name = this.constructor.name;
    this.status = status;
    this.body = body;
  }
}

class ValidationError extends AppError {
  constructor(message) {
    super(400, { error: message });
  }
}

class UnauthenticatedError extends AppError {
  constructor() {
    super(401, { error: 'Authentication required' });
  }
}

class NotFoundError extends AppError {
  constructor() {
    super(404, { error: 'Document not found' });
  }
}

class ConflictError extends AppError {
  constructor(currentVersion) {
    super(409, { error: 'Version conflict', currentVersion });
  }
}

// Storage could not answer. Keeps the original (driver) error as its cause, so the log shows what failed.
class StorageUnavailableError extends AppError {
  constructor(cause) {
    super(503, { error: 'Storage unavailable' });
    this.cause = cause;
  }
}

// Any rejection seen where storage was called, as a StorageUnavailableError (never wrapped twice).
function toStorageError(err) {
  return err instanceof StorageUnavailableError ? err : new StorageUnavailableError(err);
}

// What a log line shows for a storage failure: the original (driver) error, as Phase 2 logged it.
function storageCause(err) {
  return err instanceof StorageUnavailableError ? err.cause : err;
}

module.exports = {
  toStorageError,
  storageCause,
  AppError,
  ValidationError,
  UnauthenticatedError,
  NotFoundError,
  ConflictError,
  StorageUnavailableError
};
