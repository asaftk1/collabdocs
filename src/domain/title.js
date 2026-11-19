// Title value object (P4-D2, P4-D7b 7b-3). A title is stored trimmed and is 1 to 200 code points long.
// The trim set is written out (the characters JavaScript's trim() removes), because migration 005 uses the
// same set in btrim(); String.prototype.trim() is not used, so the rule cannot drift from the database.
const { DomainError } = require('./errors');

const TITLE_MAX = 200;
const TITLE_TRIM_CHARS = '\t\n\u000b\f\r \u00a0\u1680\u2000\u2001\u2002\u2003\u2004\u2005\u2006\u2007\u2008\u2009\u200a\u2028\u2029\u202f\u205f\u3000\ufeff';
const trimSet = new Set(TITLE_TRIM_CHARS);

function trimTitle(raw) {
  let start = 0;
  let end = raw.length;
  while (start < end && trimSet.has(raw[start])) start++;
  while (end > start && trimSet.has(raw[end - 1])) end--;
  return raw.slice(start, end);
}

// Code points, not UTF-16 units: an emoji counts 1, as Postgres char_length does.
const codePoints = (text) => [...text].length;

class Title {
  constructor(value) {
    this.value = value;
    Object.freeze(this);
  }

  // From user input (create): trims, then checks. A non-string is answered like an empty title (Phase 2).
  static of(raw) {
    const value = typeof raw === 'string' ? trimTitle(raw) : '';
    if (value.length === 0) {
      throw new DomainError('title_required', 'Title is required');
    }
    if (codePoints(value) > TITLE_MAX) {
      throw new DomainError('title_too_long', 'Title is too long');
    }
    return new Title(value);
  }

  // From storage (load): must already be a valid, trimmed title; anything else is a broken row.
  static fromStored(raw) {
    if (typeof raw !== 'string' || raw.length === 0 || trimTitle(raw) !== raw || codePoints(raw) > TITLE_MAX) {
      throw new DomainError('invalid_stored_state', 'Stored title breaks the title rule');
    }
    return new Title(raw);
  }

  toString() {
    return this.value;
  }
}

module.exports = { Title, TITLE_MAX, TITLE_TRIM_CHARS };
