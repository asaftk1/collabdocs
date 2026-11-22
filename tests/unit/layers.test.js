// All layer rules in one file (P5-D5). It merges, claims unchanged and each old check under its old name:
//   tests/unit/architecture.test.js (Phase 3 AC1, AC5, AC2 "not duplicated"; P3-D1, P3-D6, P3-D3),
//   tests/unit/domain-boundary.test.js (Phase 4 AC1, NFR2, AC3 text check; P4-D7a),
//   tests/unit/layer-rules.test.js (SRC-D1: infrastructure imports nothing from web or domain),
// and adds the three Phase 5 rules (P5-D5 import matrix): the application rule (NFR1, AC3), the web rule
// (N3b) and the composition rule (only server.js imports adapters).
//
//   AC1 (Phase 3): libraries only in src/infrastructure/adapters/ (Express, the web layer itself, only in
//        src/web/app.js); server.js imports no library. Now also over src/application/ (it is under src/).
//   AC5 (Phase 3): each library has exactly one import site; fetch only in the WorkOS adapter.
//   AC2 (Phase 3): route handlers do not log, write error statuses or catch around awaited calls.
//   domain (1)-(4) (Phase 4): the second import rule, the banned globals, a self-check, and no owner field or
//        level name in src/web/http/, src/web/realtime/ and now src/application/.
// Scope: server.js and src/**. scripts/ is a separate one-shot process with its own pg import (P3-D1).
//
// Limit of the scans (recorded since Phase 3): they read literal require('name') calls and literal text with
// comments removed. A dynamic import(), a require with a computed or variable name, or a global reached
// through an alias is not detected (the domain and application rules flag a computed require); code review
// covers those cases. The comment remover also treats `//` inside a string literal as a comment.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { builtinModules } = require('node:module');

const root = path.join(__dirname, '..', '..');

function listJs(dir) {
  if (!fs.existsSync(path.join(root, dir))) return [];
  return fs.readdirSync(path.join(root, dir), { withFileTypes: true }).flatMap((entry) => {
    const rel = path.posix.join(dir, entry.name);
    if (entry.isDirectory()) return listJs(rel);
    return entry.name.endsWith('.js') ? [rel] : [];
  });
}

// The source without comments (so a library named in a comment does not count).
const stripComments = (source) => source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:'"`])\/\/.*$/gm, '$1');
const code = (rel) => stripComments(fs.readFileSync(path.join(root, rel), 'utf8'));
const requiresIn = (source) => [...source.matchAll(/\brequire\s*\(\s*['"`]([^'"`]+)['"`]\s*\)/g)].map((m) => m[1]);
const requiresOf = (rel) => requiresIn(code(rel));
const computedRequire = (source) => (source.match(/\brequire\s*\(/g) || []).length !== requiresIn(source).length;
const isBuiltin = (name) => name.startsWith('node:') || builtinModules.includes(name);
const libraries = (rel) => requiresOf(rel).filter((name) => !name.startsWith('.') && !isBuiltin(name));
// A relative require resolved to a repo path without extension (for example 'src/domain/errors').
const target = (rel, spec) => path.posix.normalize(path.posix.join(path.posix.dirname(rel), spec)).replace(/\.js$/, '');
const targetsOf = (rel, source = code(rel)) => requiresIn(source).filter((s) => s.startsWith('.')).map((s) => target(rel, s));
const under = (t, dir) => t === dir || t.startsWith(dir + '/');

const files = ['server.js', ...listJs('src')];

// ---- Phase 3 (was tests/unit/architecture.test.js) -------------------------------------------------------

// Where each library may be imported, and nowhere else (one site each).
const importSite = {
  pg: 'src/infrastructure/adapters/postgres.js',
  'socket.io': 'src/infrastructure/adapters/socketio.js',
  redis: 'src/infrastructure/adapters/redis-fanout.js',
  '@socket.io/redis-adapter': 'src/infrastructure/adapters/redis-fanout.js',
  'prom-client': 'src/infrastructure/adapters/prometheus.js',
  express: 'src/web/app.js'
};
const fetchSite = 'src/infrastructure/adapters/workos.js';

test('the scan sees the code (it is not passing because it reads nothing)', () => {
  assert.ok(files.length >= 20, 'files scanned: ' + files.length);
  assert.deepEqual(libraries('src/infrastructure/adapters/postgres.js'), ['pg']);
  assert.ok(requiresOf('server.js').includes('./src/web/app'));
  assert.match(code(fetchSite), /\bfetch\(/);
  // Placeholder until 5d (always true today): src/application/ is read when it exists; from 5d this line
  // requires its files, and P5-D5 mutation check 11 (an empty src/application/) runs then.
  assert.deepEqual(files.filter((rel) => rel.startsWith('src/application/')), listJs('src/application'));
});

test('AC1: no library outside src/infrastructure/adapters/ (Express only in src/web/app.js); server.js requires no library', () => {
  const found = [];
  for (const rel of files) {
    for (const name of libraries(rel)) {
      if (importSite[name] !== rel) {
        found.push(rel + ' requires ' + name + (importSite[name] ? ' (allowed only in ' + importSite[name] + ')' : ' (not an approved library)'));
      }
    }
  }
  assert.deepEqual(found, []);
  assert.deepEqual(libraries('server.js'), [], 'the composition root builds adapters, it never imports a library');
});

test('AC5: each library has exactly one import site, and fetch is called only in the WorkOS adapter', () => {
  for (const [name, site] of Object.entries(importSite)) {
    const sites = files.filter((rel) => libraries(rel).includes(name));
    assert.deepEqual(sites, [site], name);
  }
  const fetchFiles = files.filter((rel) => /\bfetch\(/.test(code(rel)));
  assert.deepEqual(fetchFiles, [fetchSite]);
});

// The body of every `try { ... }` block (braces counted).
function tryBlocks(source) {
  const blocks = [];
  for (const match of source.matchAll(/\btry\s*\{/g)) {
    let depth = 1;
    let i = match.index + match[0].length;
    const start = i;
    while (depth > 0 && i < source.length) {
      if (source[i] === '{') depth++;
      if (source[i] === '}') depth--;
      i++;
    }
    blocks.push(source.slice(start, i - 1));
  }
  return blocks;
}

test('AC2 not duplicated: route handlers do not log, write error statuses, or catch around awaited calls', () => {
  const routes = listJs('src/web/http/routes');
  assert.ok(routes.length >= 3);
  for (const rel of routes) {
    const source = code(rel);
    assert.doesNotMatch(source, /\bconsole\./, rel + ': logging goes through src/infrastructure/log.js');
    const errorStatuses = [...source.matchAll(/\.status\(\s*([45]\d\d)\s*\)/g)].map((m) => m[1]);
    // The one listed exception (P3-D3): /healthz races the storage ping against 1 s and answers its own
    // 503 body, outside the error mapper. Every other route leaves both to the mapper.
    const healthz = rel === 'src/web/http/routes/ops.js';
    assert.deepEqual(errorStatuses, healthz ? ['503'] : [], rel + ': error statuses come from typed errors and the error mapper');
    const awaitedTries = tryBlocks(source).filter((block) => /\bawait\b/.test(block));
    assert.equal(awaitedTries.length, healthz ? 1 : 0, rel + ': no try/catch around an awaited (storage or provider) call');
  }
});

// ---- Phase 4 (was tests/unit/domain-boundary.test.js) ----------------------------------------------------

const expectedDomain = ['access-level.js', 'document.js', 'errors.js', 'events.js', 'revision.js', 'title.js'];
const domainFiles = listJs('src/domain');

function domainImportViolations(rel, source) {
  const found = requiresIn(source).filter((spec) => !spec.startsWith('.') || !target(rel, spec).startsWith('src/domain/'));
  if (computedRequire(source)) found.push('require with a computed name');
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
  assert.deepEqual(domainFiles.map((rel) => path.posix.basename(rel)).sort(), expectedDomain);
  for (const rel of domainFiles) assert.ok(code(rel).length > 200, rel + ' is read');
  assert.deepEqual(requiresOf('src/domain/document.js').sort(), ['./access-level', './errors', './events', './revision', './title']);
  const planted = "const c = require('node:crypto'); require('../errors'); require('pg'); require(name);\n" +
    'Date.now(); new Date(); Date(); Math.random(); process.env; console.log(); fetch(u); setTimeout(f); setInterval(f); globalThis.x; import("x");\n' +
    'crypto.randomUUID(); performance.now(); setImmediate(f); queueMicrotask(f);';
  assert.deepEqual(domainImportViolations('src/domain/x.js', planted), ['node:crypto', '../errors', 'pg', 'require with a computed name']);
  assert.deepEqual(bannedIn(planted), Object.keys(banned));
  assert.deepEqual(bannedIn(stripComments('// Date.now() in a comment\nnew Date(t.getTime());')), [], 'comments and Date with an argument are allowed');
  assert.deepEqual(bannedIn('x = (new Date).getTime();'), ['new Date()']);
  assert.deepEqual(bannedIn('x = new Date;'), ['new Date()']);
});

const permissionWords = /\bowner_?id\b|\bowner_id\b|\b(owner|editor|viewer)\b/i;

// Phase 5 (P5-D5): the scan now also covers src/application/; the name is kept.
test('(4) AC3: src/web/http/ and src/web/realtime/ hold no permission rule (no owner field, no level name)', () => {
  const scanned = [...listJs('src/web/http'), ...listJs('src/web/realtime'), ...listJs('src/application')];
  assert.ok(scanned.length >= 9 && scanned.includes('src/web/realtime/handlers.js'), 'files scanned: ' + scanned.length);
  assert.ok(permissionWords.test('x.ownerId') && permissionWords.test("'viewer'") && !permissionWords.test('owners'), 'the pattern works');
  const found = scanned.filter((rel) => permissionWords.test(code(rel)));
  assert.deepEqual(found, []);
});

test('(1) AC1: a domain file requires only relative paths inside src/domain/', () => {
  const found = domainFiles.flatMap((rel) => domainImportViolations(rel, code(rel)).map((v) => rel + ': ' + v));
  assert.deepEqual(found, []);
});

test('(2) NFR2: no banned global in the domain (clock, randomness, environment, I/O, timers)', () => {
  const found = domainFiles.flatMap((rel) => bannedIn(code(rel)).map((name) => rel + ': ' + name));
  assert.deepEqual(found, []);
});

// ---- SRC-D1 (was tests/unit/layer-rules.test.js) ---------------------------------------------------------

// Phase 5 (P5-D5): src/application/ is now forbidden too; the name is kept.
test('src/infrastructure/ imports nothing from src/web/ or src/domain/', () => {
  const infra = listJs('src/infrastructure');
  assert.ok(infra.length >= 10, 'files scanned: ' + infra.length);
  // Self-check: the scan sees the one known relative require (the Postgres adapter's typed errors).
  assert.ok(targetsOf('src/infrastructure/adapters/postgres.js').includes('src/infrastructure/errors'));
  const found = infra.flatMap((rel) => targetsOf(rel)
    .filter((t) => ['src/web', 'src/domain', 'src/application'].some((dir) => under(t, dir)))
    .map((t) => rel + ' requires ' + t));
  assert.deepEqual(found, []);
});

// ---- Phase 5 (P5-D5), new ------------------------------------------------------------------------------

// Application rule: only src/application/, src/domain/ and node:crypto (ports and adapters are injected).
function applicationViolations(rel, source) {
  const found = requiresIn(source).filter((spec) => spec.startsWith('.')
    ? !['src/application', 'src/domain'].some((dir) => under(target(rel, spec), dir))
    : spec !== 'node:crypto');
  if (computedRequire(source)) found.push('require with a computed name');
  if (/^\s*import\s/m.test(source)) found.push('static import');
  return found;
}

test('application rule: src/application/ imports only src/application/, src/domain/ and node:crypto (NFR1, AC3)', () => {
  // Self-check on planted text (src/application/ is empty until 5b).
  const planted = "require('express'); require('../web/ids'); require('../infrastructure/adapters/postgres');\n" +
    "require('node:fs'); require('../infrastructure/errors'); require(name);\n" +
    "require('./errors'); require('../domain/document'); require('node:crypto');\nimport x from 'express';";
  assert.deepEqual(applicationViolations('src/application/x.js', planted),
    ['express', '../web/ids', '../infrastructure/adapters/postgres', 'node:fs', '../infrastructure/errors', 'require with a computed name', 'static import']);
  const found = listJs('src/application').flatMap((rel) => applicationViolations(rel, code(rel)).map((v) => rel + ': ' + v));
  assert.deepEqual(found, []);
});

// Ratchet (architect, 2026-11-22, 5a): the domain imports src/web/ still has on the Phase 4 code. Each entry
// must still exist (delete it when 5c/5d removes the import); 5d ends with an empty list. Any other import
// is caught from 5a on.
const webDomainRatchet = [
  'src/web/http/routes/docs.js requires src/domain/document',
  'src/web/http/routes/docs.js requires src/domain/revision',
  'src/web/realtime/handlers.js requires src/domain/document',
  'src/web/realtime/handlers.js requires src/domain/access-level'
];

// Web rule: no adapters, no ports, from the infrastructure only errors and log, from the domain only errors.
function webViolations(rel, source) {
  return targetsOf(rel, source).filter((t) =>
    under(t, 'src/infrastructure') ? !['src/infrastructure/errors', 'src/infrastructure/log'].includes(t)
      : under(t, 'src/domain') ? t !== 'src/domain/errors'
        : false).map((t) => rel + ' requires ' + t);
}

test('web rule: src/web/ imports no adapters or ports, and from the domain only errors.js (N3b)', () => {
  const planted = "require('../../infrastructure/adapters/postgres'); require('../../infrastructure/ports/documents');\n" +
    "require('../../domain/document'); require('../../domain/errors'); require('../../infrastructure/errors'); require('../ids');";
  assert.deepEqual(webViolations('src/web/http/x.js', planted), [
    'src/web/http/x.js requires src/infrastructure/adapters/postgres',
    'src/web/http/x.js requires src/infrastructure/ports/documents',
    'src/web/http/x.js requires src/domain/document'
  ]);
  const web = listJs('src/web');
  assert.ok(web.length >= 10, 'files scanned: ' + web.length);
  const found = web.flatMap((rel) => webViolations(rel, code(rel)));
  assert.deepEqual(found.filter((v) => !webDomainRatchet.includes(v)), []);
  assert.deepEqual(webDomainRatchet.filter((v) => !found.includes(v)), [], 'a ratchet entry no longer needed: delete it');
});

test('composition rule: only server.js imports src/infrastructure/adapters/', () => {
  assert.ok(targetsOf('server.js').some((t) => under(t, 'src/infrastructure/adapters')), 'the scan sees server.js build the adapters');
  const found = files.filter((rel) => rel !== 'server.js')
    .flatMap((rel) => targetsOf(rel).filter((t) => under(t, 'src/infrastructure/adapters')).map((t) => rel + ' requires ' + t));
  assert.deepEqual(found, []);
});
