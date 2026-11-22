// Application errors (P5-D3). Shaped like DomainError: a code, a message and details, never an HTTP status.
// They cover what the domain cannot know: a row that is not there, and a write that lost a race. The web
// layer maps each code to one status and body (the error mapper's table, 5c).
const CODES = Object.freeze([
  'not_found', // 404 "Document not found"
  'revision_not_found', // 404 "Revision not found"
  'conflict' // 409, details: { currentVersion, shared? } (shared only on U4, for the conflict metric, M1)
]);

class ApplicationError extends Error {
  constructor(code, message, details) {
    if (!CODES.includes(code)) {
      throw new TypeError('Unknown application error code: ' + code);
    }
    super(message);
    this.name = 'ApplicationError';
    this.code = code;
    this.details = details;
  }
}

const notFound = () => new ApplicationError('not_found', 'Document not found');
const revisionNotFound = () => new ApplicationError('revision_not_found', 'Revision not found');
const conflict = (details) => new ApplicationError('conflict', 'Version conflict', details);

module.exports = { ApplicationError, CODES, notFound, revisionNotFound, conflict };
