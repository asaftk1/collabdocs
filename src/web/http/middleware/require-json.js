const { AppError } = require('../../../infrastructure/errors');

// POST and PUT must be JSON (CSRF hardening, P2-D2b): a cross-site HTML form cannot send it.
// This includes logout, so a cross-site form cannot log a user out.
function requireJson(req, res, next) {
  if ((req.method === 'POST' || req.method === 'PUT') && !req.is('application/json')) {
    return next(new AppError(415, { error: 'Content-Type must be application/json' }));
  }
  next();
}

module.exports = { requireJson };
