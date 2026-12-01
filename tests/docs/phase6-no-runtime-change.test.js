// Phase 6 AC5 (P6-D1, P6-D2): Phase 6 changes no code the server runs and no prior test file.
// Over the CLOSED range from the last Phase 5 commit (ca42573) to the last Phase 6 commit (2d8e5d7): no runtime
// path is changed, no test file that existed at ca42573 is deleted, modified, renamed or retyped, except
// tests/test-counts.json, whose floors may only rise. If this passes, the code under test in Phase 6 is the
// code that last passed. Re-scoped on 2026-12-01 (P2-F2): the claim is about Phase 6 only, so commits after
// 2d8e5d7 (the UI side task and sub-phase 2f) are outside it. The untracked-file check moved to
// tests/unit/tests-frozen.test.js (it covers every runtime and test path, for every commit).
// Limit: needs git and the history that contains both commits (a shallow clone fails with a clear message).
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const baseline = 'ca42573';
const phase6End = '2d8e5d7';
const root = path.join(__dirname, '..', '..');
const runtimePaths = [
  'src', 'public', 'server.js', 'scripts', 'db', 'nginx', 'monitoring', 'docker-compose.yml',
  'Dockerfile', '.dockerignore', '.env.example', 'package.json', 'package-lock.json'
];
const floorsFile = 'tests/test-counts.json';

function git(args) {
  const result = spawnSync('git', args, { cwd: root, encoding: 'utf8' });
  assert.equal(result.status, 0, 'git ' + args.join(' ') + ': ' + result.stderr);
  return result.stdout;
}

test('commits ' + baseline + ' and ' + phase6End + ' are in the history', () => {
  for (const commit of [baseline, phase6End]) {
    const found = spawnSync('git', ['cat-file', '-e', commit + '^{commit}'], { cwd: root });
    assert.equal(found.status, 0, 'commit ' + commit + ' is not available (no git, or a shallow clone); this check needs the full history');
  }
});

test('no runtime file changed between ' + baseline + ' and ' + phase6End, () => {
  assert.equal(git(['diff', '--name-only', baseline, phase6End, '--', ...runtimePaths]), '', 'runtime files changed in Phase 6');
});

test('no test file that existed at ' + baseline + ' is deleted, modified, renamed or retyped by ' + phase6End + ' (except the floors)', () => {
  const diff = git(['diff', '--no-renames', '--diff-filter=DMRT', '--name-status', baseline, phase6End, '--', 'tests', ':(exclude)' + floorsFile]);
  assert.equal(diff, '', 'prior test files changed:\n' + diff);
});

test('each count floor at ' + phase6End + ' is at or above its value at ' + baseline, () => {
  const before = JSON.parse(git(['show', baseline + ':./' + floorsFile]));
  const now = JSON.parse(git(['show', phase6End + ':./' + floorsFile]));
  for (const [group, floor] of Object.entries(before)) {
    assert.ok(Number.isInteger(now[group]) && now[group] >= floor, group + ': ' + now[group] + ' is below ' + floor);
  }
});
