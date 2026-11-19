// The shared title case table (P4-D7b 7b-3). The domain unit test (tests/unit/domain-values.test.js) and
// the Postgres test of migration 005's CHECK (4b) must agree on every case.
//   value:       the raw string
//   of:          what Title.of(value) gives on create: the stored (trimmed) title, or the error code
//   validStored: whether the exact string is a valid stored title (domain Title.fromStored, database CHECK)
const emoji = '\u{1F600}'; // 1 code point, 2 UTF-16 units

module.exports = [
  { name: 'plain title', value: 'Plan', of: 'Plan', validStored: true },
  { name: 'ASCII spaces around', value: '  Plan  ', of: 'Plan', validStored: false },
  { name: 'empty', value: '', of: 'title_required', validStored: false },
  { name: 'only spaces', value: '   ', of: 'title_required', validStored: false },
  { name: 'only U+3000', value: '\u3000', of: 'title_required', validStored: false },
  { name: 'only U+00A0', value: '\u00a0', of: 'title_required', validStored: false },
  { name: 'non-ASCII whitespace around', value: '\u3000Plan\u00a0', of: 'Plan', validStored: false },
  { name: 'line separator and BOM around', value: '\u2028Plan\ufeff', of: 'Plan', validStored: false },
  { name: 'tab, CR, LF, VT, FF around', value: '\t\r\n\u000b\fPlan\t', of: 'Plan', validStored: false },
  { name: 'whitespace inside is kept', value: 'a\u3000b c', of: 'a\u3000b c', validStored: true },
  { name: 'U+200B is not whitespace for trim()', value: '\u200b', of: '\u200b', validStored: true },
  { name: 'U+0085 is not whitespace for trim()', value: '\u0085x', of: '\u0085x', validStored: true },
  { name: '200 ASCII characters', value: 'a'.repeat(200), of: 'a'.repeat(200), validStored: true },
  { name: '201 ASCII characters', value: 'a'.repeat(201), of: 'title_too_long', validStored: false },
  { name: '200 emoji (400 UTF-16 units) at the limit', value: emoji.repeat(200), of: emoji.repeat(200), validStored: true },
  { name: '201 emoji', value: emoji.repeat(201), of: 'title_too_long', validStored: false },
  { name: '200 characters after trimming', value: '  ' + 'b'.repeat(200) + '\u3000', of: 'b'.repeat(200), validStored: false },
  // One trailing case per character that trim() removes (4b reviewer finding 3), generated from JavaScript's
  // own trim(), not from the domain's constant or the migration's set, so a typo in either fails a case.
  ...Array.from({ length: 0x10000 }, (_, cp) => String.fromCharCode(cp))
    .filter((ch) => ch.trim() === '')
    .map((ch) => ({
      name: 'trailing U+' + ch.charCodeAt(0).toString(16).toUpperCase().padStart(4, '0'),
      value: 'x' + ch,
      of: 'x',
      validStored: false
    }))
];
