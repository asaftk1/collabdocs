// Revision: an immutable entity identified by (document, number), its own append-only aggregate (P4-D2,
// P4-D4, P4-D5 5a). Created only by Document.save() and Document.restore(), or loaded from storage; one
// construction path, so an invalid revision cannot exist (any failure is a broken row or a domain bug: 500).
const { DomainError } = require('./errors');

const MAX_VERSION = 2147483647;
const KINDS = Object.freeze(['baseline', 'checkpoint', 'before_restore', 'restore']);

const isWhole = (n, min, max) => Number.isInteger(n) && n >= min && n <= max;
const isTime = (t) => t instanceof Date && !Number.isNaN(t.getTime());

function check(ok, what) {
  if (!ok) {
    throw new DomainError('invalid_stored_state', 'Invalid revision: ' + what);
  }
}

class Revision {
  constructor({ docId, number, content, savedBy, kind, restoredFrom, docVersion, createdAt }) {
    check(typeof docId === 'string' && docId.length > 0, 'docId');
    check(isWhole(number, 1, MAX_VERSION), 'number');
    check(typeof content === 'string', 'content');
    check(savedBy === null || (typeof savedBy === 'string' && savedBy.length > 0), 'savedBy');
    check(KINDS.includes(kind), 'kind');
    check(kind === 'restore' ? isWhole(restoredFrom, 1, number - 1) : restoredFrom === null, 'restoredFrom');
    check(isWhole(docVersion, 1, MAX_VERSION), 'docVersion');
    check(isTime(createdAt), 'createdAt');
    this.docId = docId;
    this.number = number;
    this.content = content;
    this.savedBy = savedBy;
    this.kind = kind;
    this.restoredFrom = restoredFrom;
    this.docVersion = docVersion;
    this.createdAt = new Date(createdAt.getTime());
    Object.freeze(this);
  }
}

module.exports = { Revision, KINDS, MAX_VERSION };
