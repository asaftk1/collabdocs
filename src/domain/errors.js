// Domain errors (P4-D7a, P4-D7c 7c-3). The domain names what went wrong with a code and a business
// message; the web layer maps the code to its HTTP answer. The domain never imports src/infrastructure/errors.js.
const CODES = Object.freeze([
  'not_member', // 404
  'forbidden', // 403
  'title_required', // 400
  'title_too_long', // 400
  'share_with_owner', // 400 (domain rule)
  'collaborator_cap', // 400 (domain rule)
  'owner_cannot_leave', // 400 (domain rule)
  'cannot_remove_owner', // 400 (domain rule)
  'invalid_level', // 400 (domain rule)
  'no_account', // 400 (domain rule)
  'stale_version', // 409, details.currentVersion
  'limit_reached', // 503, kind=storage (P4-D2 option c)
  'invalid_stored_state' // 500, kind=invariant (P4-D7c 7c-4)
]);

class DomainError extends Error {
  constructor(code, message, details) {
    if (!CODES.includes(code)) {
      throw new TypeError('Unknown domain error code: ' + code);
    }
    super(message);
    this.name = 'DomainError';
    this.code = code;
    this.details = details;
  }
}

module.exports = { DomainError, CODES };
