// Phase 3 AC1, AC5 and AC2 ("not duplicated"), checked on the source (P3-D1, P3-D6, P3-D3).
//   AC1: no off-the-shelf library is imported by a route handler: libraries are imported only in
//        src/infrastructure/adapters/ (and Express, the web layer itself, only in src/web/app.js; P3-D1).
//   AC5: each library has exactly one import site, so a technology swap touches one file; fetch (the
//        WorkOS API, P2-S10 L1) is called only in src/infrastructure/adapters/workos.js.
//   AC2: route handlers do not log, do not write error statuses and do not catch around awaited calls:
//        that is the error mapper's job (src/web/http/middleware/error-mapper.js).
// Scope: server.js and src/**. scripts/ is a separate one-shot process with its own pg import (P3-D1).
//
// Limit of the scan (recorded in the Phase 3 documentation): it reads literal require('name') calls and
// literal `fetch(` text. A dynamic import(), a require with a computed or variable name, or fetch reached
// through an alias (const f = globalThis.fetch) is not detected. Code review covers those cases.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { builtinModules } = require('node:module');

const root = path.join(__dirname, '..', '..');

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

function listJs(dir) {
  return fs.readdirSync(path.join(root, dir), { withFileTypes: true }).flatMap((entry) => {
    const rel = path.posix.join(dir, entry.name);
    if (entry.isDirectory()) return listJs(rel);
    return entry.name.endsWith('.js') ? [rel] : [];
  });
}

// The source without comments (so a library named in a comment does not count).
function code(rel) {
  return fs.readFileSync(path.join(root, rel), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:'"`])\/\/.*$/gm, '$1');
}

const files = ['server.js', ...listJs('src')];
const isBuiltin = (name) => name.startsWith('node:') || builtinModules.includes(name);
const requiresOf = (rel) => [...code(rel).matchAll(/\brequire\(\s*['"]([^'"]+)['"]\s*\)/g)].map((m) => m[1]);
const libraries = (rel) => requiresOf(rel).filter((name) => !name.startsWith('.') && !isBuiltin(name));

test('the scan sees the code (it is not passing because it reads nothing)', () => {
  assert.ok(files.length >= 20, 'files scanned: ' + files.length);
  assert.deepEqual(libraries('src/infrastructure/adapters/postgres.js'), ['pg']);
  assert.ok(requiresOf('server.js').includes('./src/web/app'));
  assert.match(code(fetchSite), /\bfetch\(/);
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
