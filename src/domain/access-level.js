// Access level value object and the rights table (P4-D3). This table is the one source of truth for
// "can this user do X to this document"; Document.can() is the only reader.
const { DomainError } = require('./errors');

const OWNER = 'owner';
const EDITOR = 'editor';
const VIEWER = 'viewer';
const LEVELS = Object.freeze([OWNER, EDITOR, VIEWER]);

// Leave is not here: it is a rule of its own (the owner cannot leave), see Document.leave().
const RIGHTS = Object.freeze({
  read: Object.freeze([OWNER, EDITOR, VIEWER]),
  edit: Object.freeze([OWNER, EDITOR]),
  history: Object.freeze([OWNER, EDITOR]),
  restore: Object.freeze([OWNER, EDITOR]),
  share: Object.freeze([OWNER]),
  viewAccess: Object.freeze([OWNER]),
  delete: Object.freeze([OWNER])
});
const ACTIONS = Object.freeze(Object.keys(RIGHTS));

// level is one of LEVELS, or null for a non-member.
function allows(level, action) {
  if (!RIGHTS[action]) {
    throw new TypeError('Unknown action: ' + action);
  }
  return level !== null && RIGHTS[action].includes(level);
}

// Only Editor and Viewer are ever granted; Owner and anything unknown is one rule (4a point E).
function grantable(level) {
  if (level !== EDITOR && level !== VIEWER) {
    throw new DomainError('invalid_level', 'Level must be editor or viewer');
  }
  return level;
}

module.exports = { AccessLevel: Object.freeze({ OWNER, EDITOR, VIEWER, LEVELS, ACTIONS, RIGHTS, allows, grantable }) };
