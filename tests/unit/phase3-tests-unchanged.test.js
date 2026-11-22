// Phase 4 AC7 guard (P4-D7d 7d-3, 7d-5 (b)): every test file that existed at the last Phase 3 commit
// (d651e63), the runner tests/run.js included, is byte-identical to it, except the approved allow-list
// below; the `scripts` of package.json are unchanged too. Files added since d651e63 are allowed (new Phase 4
// tests). A second check fails if any test file skips, marks todo or runs only some tests.
// The Phase 3 guard (prior-tests-unchanged.test.js, baseline 296990d) is separate and untouched.
// Limit: needs git and the history that contains d651e63 (a shallow clone fails with a clear message).
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const baseline = 'd651e63';
const root = path.join(__dirname, '..', '..');

// Approved allow-list (P4-D7d 7d-2, 7d-5): each file may change in Phase 4, for its reason only. Every change
// comes with an "old claim -> the test that now proves it" mapping, shown per sub-phase.
const allowed = {
  'tests/contract/documents.contract.js': 'its port methods are replaced by the plain-data port (P4-D7b 7b-1), 4b; then path-only change after src/ restructure by layer, claim unchanged (2026-11-22)',
  'tests/fakes/memory-storage.js': 'the in-memory storage implements the new port methods (P4-D7b), 4b; then path-only change after src/ restructure by layer, claim unchanged (2026-11-22)',
  'tests/unit/handlers-docs.test.js': 'handlers call the domain; the 2147483647 answers keep their meaning (P4-D2), 4c',
  'tests/unit/realtime-handlers.test.js': '4c: documents.create needs now; 4d: join asks the domain, edits check the stored right, the sweep re-checks access (P4-D5, P4-D7c)',
  'tests/fakes/memory-realtime.js': 'the in-memory gateway implements disconnectFromDoc and the richer localConnections (P4-D7c 7c-6), 4d',
  'tests/run.js': 'the count floors read from tests/test-counts.json (P4-D7d 7d-5 (a)), 4a',
  'tests/unit/contracts.test.js': 'its fault-switch test called documents.list(where), removed in 4c; now listForUser, same claim (4c point 2, approved 2026-11-19); then path-only change after src/ restructure by layer, claim unchanged (2026-11-22)',
  'tests/unit/architecture.test.js': 'path-only change after src/ restructure by layer, claim unchanged (2026-11-22)',
  'tests/unit/middleware.test.js': 'path-only change after src/ restructure by layer, claim unchanged (2026-11-22)',
  'tests/unit/public-collision.test.js': 'path-only change after src/ restructure by layer, claim unchanged (2026-11-22)',
  'tests/unit/workos-adapter.test.js': 'path-only change after src/ restructure by layer, claim unchanged (2026-11-22)',
  'tests/unit/metrics.test.js': 'path-only change after src/ restructure by layer, claim unchanged (2026-11-22)',
  'tests/fakes/test-app.js': 'path-only change after src/ restructure by layer, claim unchanged (2026-11-22)',
  'tests/contract/sessions.contract.js': 'path-only change after src/ restructure by layer, claim unchanged (2026-11-22)',
  'tests/contract/users.contract.js': 'path-only change after src/ restructure by layer, claim unchanged (2026-11-22)',
  'tests/contract/postgres.run.js': 'path-only change after src/ restructure by layer, claim unchanged (2026-11-22)',
  'tests/contract/workos.run.js': 'path-only change after src/ restructure by layer, claim unchanged (2026-11-22)'
};

// The one named exception to the skip check (4a point A): the opt-in staging group skips itself when the
// WorkOS keys are missing on purpose, and it is not part of `npm test`.
const skipException = {
  'tests/workos/staging.test.js': 'opt-in staging group (npm run test:workos); skips itself without keys; not part of npm test'
};

function git(args) {
  return spawnSync('git', args, { cwd: root, encoding: 'utf8' });
}

test('Phase 3 test files and the runner are unchanged since ' + baseline + ', except the allow-list', () => {
  assert.equal(git(['cat-file', '-e', baseline + '^{commit}']).status, 0, 'commit ' + baseline + ' is not available (no git, or a shallow clone)');
  for (const file of Object.keys(allowed)) {
    assert.equal(git(['cat-file', '-e', baseline + ':./' + file]).status, 0, 'allow-list entry did not exist at ' + baseline + ': ' + file);
  }
  const excludes = Object.keys(allowed).map((file) => ':(exclude)' + file);
  const diff = git(['diff', '--no-renames', '--diff-filter=DMRT', '--name-status', baseline, '--', 'tests', ...excludes]);
  assert.equal(diff.status, 0, diff.stderr);
  assert.equal(diff.stdout, '', 'Phase 3 tests changed outside the allow-list:\n' + diff.stdout);
});

test('the package.json scripts are unchanged since ' + baseline, () => {
  const old = git(['show', baseline + ':./package.json']);
  assert.equal(old.status, 0, old.stderr);
  const now = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
  assert.deepEqual(now.scripts, JSON.parse(old.stdout).scripts);
});

function listJs(dir) {
  return fs.readdirSync(path.join(root, dir), { withFileTypes: true }).flatMap((entry) => {
    const rel = path.posix.join(dir, entry.name);
    if (entry.isDirectory()) return listJs(rel);
    return entry.name.endsWith('.js') ? [rel] : [];
  });
}

test('no test file skips, marks todo, or runs only some tests (one named exception)', () => {
  const files = listJs('tests');
  assert.ok(files.length >= 60, 'files scanned: ' + files.length);
  for (const file of Object.keys(skipException)) assert.ok(files.includes(file), 'exception file exists: ' + file);
  // Written without the literal words, so this file does not match itself.
  const patterns = [/\.(skip|todo|only)\b/, /[{,]\s*(skip|todo|only)\s*[:,}]/];
  const found = files
    .filter((file) => !skipException[file])
    .filter((file) => {
      const source = fs.readFileSync(path.join(root, file), 'utf8');
      return patterns.some((p) => p.test(source));
    });
  assert.deepEqual(found, []);
});
