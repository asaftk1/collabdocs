// Phase 4 AC1, NFR1, NFR2 (P4-D7a 7a-2 to 7a-4): the domain layer imports nothing from outside src/domain/
// and uses no global that reaches the clock, randomness, the environment or I/O.
//   (1) the second import rule: a domain file requires only relative paths that stay inside src/domain/
//       (no libraries, no node: built-ins, not src/infrastructure/errors.js, src/infrastructure/ports/, src/infrastructure/log.js or src/web/ids.js);
//   (2) the banned globals (7a-3, plus crypto, performance, setImmediate, queueMicrotask by the 2026-11-19 amendment);
//   (3) a self-check that the scan really reads the six domain files and that its patterns catch a planted
//       violation (it is not passing because it reads nothing);
//   (4) AC3 text check: the code in src/web/http/ (4c) and src/web/realtime/ (4d) contains no ownerId /
//       owner_id and no access level name (phase4-plan.md section 8.1, point B). A heuristic: the real
//       proof of AC3 is the API test of the P4-D3 rights table (tests/api/sharing-rights.test.js).
// Limit (as in Phase 3): the scan reads code text with comments removed. A require with a computed name,
// or a global reached through an alias, is not seen; code review covers those cases. The comment remover
// also treats `//` inside a string literal as a comment, so the rest of that line is not scanned (no domain
// file has such a string today).
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const domainDir = path.join(__dirname, '..', '..', 'src', 'domain');
const expectedFiles = ['access-level.js', 'document.js', 'errors.js', 'events.js', 'revision.js', 'title.js'];

const stripComments = (source) => source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:'"`])\/\/.*$/gm, '$1');
const files = fs.readdirSync(domainDir).filter((f) => f.endsWith('.js')).sort();
const code = Object.fromEntries(files.map((f) => [f, stripComments(fs.readFileSync(path.join(domainDir, f), 'utf8'))]));

const requiresOf = (source) => [...source.matchAll(/\brequire\s*\(\s*['"`]([^'"`]+)['"`]\s*\)/g)].map((m) => m[1]);
const insideDomain = (spec) => spec.startsWith('.') && path.resolve(domainDir, spec).startsWith(domainDir + path.sep);

function importViolations(source) {
  const found = requiresOf(source).filter((spec) => !insideDomain(spec));
  // Any require whose argument is not a plain string literal (a computed name) is a violation too.
  const all = source.match(/\brequire\s*\(/g) || [];
  if (all.length !== requiresOf(source).length) found.push('require with a computed name');
  if (/^\s*import\s/m.test(source)) found.push('static import');
  return found;
}

const banned = {
  'Date.now': /\bDate\s*\.\s*now\b/,
  // new Date() with no argument, also written `new Date;` or `(new Date)`; a bare Date() call reads the clock too.
  'new Date()': /\bnew\s+Date\b(?!\s*\(\s*[^)\s])/,
  'Date()': /(?<!\bnew\s+)\bDate\s*\(/,
  'Math.random': /\bMath\s*\.\s*random\b/,
  process: /\bprocess\b/,
  console: /\bconsole\b/,
  fetch: /\bfetch\b/,
  setTimeout: /\bsetTimeout\b/,
  setInterval: /\bsetInterval\b/,
  globalThis: /\bglobalThis\b/,
  'import(': /\bimport\s*\(/,
  // Added by the P4-D7a amendment of 2026-11-19 (reviewer finding 2 in 4a): Node globals that need no import.
  crypto: /\bcrypto\b/,
  performance: /\bperformance\b/,
  setImmediate: /\bsetImmediate\b/,
  queueMicrotask: /\bqueueMicrotask\b/
};
const bannedIn = (source) => Object.keys(banned).filter((name) => banned[name].test(source));

test('(3) the scan reads the six domain files, and its patterns catch planted violations', () => {
  assert.deepEqual(files, expectedFiles);
  for (const f of files) assert.ok(code[f].length > 200, f + ' is read');
  assert.deepEqual(requiresOf(code['document.js']).sort(), ['./access-level', './errors', './events', './revision', './title']);
  const planted = "const c = require('node:crypto'); require('../errors'); require('pg'); require(name);\n" +
    'Date.now(); new Date(); Date(); Math.random(); process.env; console.log(); fetch(u); setTimeout(f); setInterval(f); globalThis.x; import("x");\n' +
    'crypto.randomUUID(); performance.now(); setImmediate(f); queueMicrotask(f);';
  assert.deepEqual(importViolations(planted), ['node:crypto', '../errors', 'pg', 'require with a computed name']);
  assert.deepEqual(bannedIn(planted), Object.keys(banned));
  assert.deepEqual(bannedIn(stripComments('// Date.now() in a comment\nnew Date(t.getTime());')), [], 'comments and Date with an argument are allowed');
  assert.deepEqual(bannedIn('x = (new Date).getTime();'), ['new Date()']);
  assert.deepEqual(bannedIn('x = new Date;'), ['new Date()']);
});

const root = path.join(__dirname, '..', '..');
function listJs(dir) {
  return fs.readdirSync(path.join(root, dir), { withFileTypes: true }).flatMap((entry) => {
    const rel = path.posix.join(dir, entry.name);
    if (entry.isDirectory()) return listJs(rel);
    return entry.name.endsWith('.js') ? [rel] : [];
  });
}
const permissionWords = /\bowner_?id\b|\bowner_id\b|\b(owner|editor|viewer)\b/i;

test('(4) AC3: src/web/http/ and src/web/realtime/ hold no permission rule (no owner field, no level name)', () => {
  const httpFiles = [...listJs('src/web/http'), ...listJs('src/web/realtime')];
  assert.ok(httpFiles.length >= 9 && httpFiles.includes('src/web/realtime/handlers.js'), 'files scanned: ' + httpFiles.length);
  assert.ok(permissionWords.test('x.ownerId') && permissionWords.test("'viewer'") && !permissionWords.test('owners'), 'the pattern works');
  const found = httpFiles.filter((rel) => permissionWords.test(stripComments(fs.readFileSync(path.join(root, rel), 'utf8'))));
  assert.deepEqual(found, []);
});

test('(1) AC1: a domain file requires only relative paths inside src/domain/', () => {
  const found = files.flatMap((f) => importViolations(code[f]).map((v) => f + ': ' + v));
  assert.deepEqual(found, []);
});

test('(2) NFR2: no banned global in the domain (clock, randomness, environment, I/O, timers)', () => {
  const found = files.flatMap((f) => bannedIn(code[f]).map((name) => f + ': ' + name));
  assert.deepEqual(found, []);
});
