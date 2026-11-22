// Side task "source tree by layer" (2026-11-22): src/infrastructure/ (ports, adapters, errors, log) imports
// nothing from src/web/ or src/domain/. The other two rules are elsewhere: the domain imports nothing outside
// src/domain/ (domain-boundary.test.js), and libraries only in src/infrastructure/adapters/ (architecture.test.js).
// Limit (same as those scans): it reads literal relative require('...') paths with comments removed; a
// computed require or a dynamic import() is not seen.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const src = path.join(__dirname, '..', '..', 'src');
const infraDir = path.join(src, 'infrastructure');
const forbidden = [path.join(src, 'web'), path.join(src, 'domain')];

const stripComments = (source) => source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:'"`])\/\/.*$/gm, '$1');
const listJs = (dir) => fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
  e.isDirectory() ? listJs(path.join(dir, e.name)) : e.name.endsWith('.js') ? [path.join(dir, e.name)] : []);
const relativeRequires = (file) =>
  [...stripComments(fs.readFileSync(file, 'utf8')).matchAll(/\brequire\s*\(\s*['"`](\.[^'"`]*)['"`]\s*\)/g)]
    .map((m) => path.resolve(path.dirname(file), m[1]));

test('src/infrastructure/ imports nothing from src/web/ or src/domain/', () => {
  const files = listJs(infraDir);
  assert.ok(files.length >= 10, 'files scanned: ' + files.length);
  // Self-check: the scan sees the one known relative require (the Postgres adapter's typed errors).
  assert.ok(relativeRequires(path.join(infraDir, 'adapters', 'postgres.js')).includes(path.join(infraDir, 'errors')));
  const found = files.flatMap((file) => relativeRequires(file)
    .filter((target) => forbidden.some((dir) => target === dir || target.startsWith(dir + path.sep)))
    .map((target) => path.relative(src, file) + ' requires ' + path.relative(src, target)));
  assert.deepEqual(found, []);
});
