// Phase 3 AC4 guard: the Phase 1 and Phase 2 tests and their helpers are byte-identical to the last
// Phase 2 commit (296990d). No exceptions (P3-C). tests/run.js (the runner) is not in the list; its change
// is reviewed by hand.
// Limit: the guard needs git and the history that contains 296990d (a normal clone has it; a tarball or a
// shallow clone does not, and then this test fails with a clear message rather than passing silently).
// It compares tracked files only: a new untracked file inside these folders is not detected.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const baseline = '296990d';
const guarded = [
  'tests/api',
  'tests/stack',
  'tests/load',
  'tests/docs',
  'tests/helpers',
  'tests/compose.test.yml',
  'tests/workos'
];
const root = path.join(__dirname, '..', '..');

test('prior tests are unchanged since ' + baseline + ' (AC4)', () => {
  const known = spawnSync('git', ['cat-file', '-e', baseline + '^{commit}'], { cwd: root });
  assert.equal(known.status, 0, 'commit ' + baseline + ' is not available (no git, or a shallow clone)');
  const diff = spawnSync('git', ['diff', '--stat', baseline, '--', ...guarded], { cwd: root, encoding: 'utf8' });
  assert.equal(diff.status, 0, diff.stderr);
  assert.equal(diff.stdout, '', 'prior tests changed:\n' + diff.stdout);
});
