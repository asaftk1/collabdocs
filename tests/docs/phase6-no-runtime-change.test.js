// Phase 6 AC5 (P6-D1, P6-D2): Phase 6 changes no code the server runs and no prior test file.
// Against the last Phase 5 commit (ca42573): no runtime path is changed or has an untracked file, no test
// file that existed then is deleted, modified, renamed or retyped, except tests/test-counts.json, whose
// floors may only rise. If this passes, the code under test is the code that last passed.
// Untracked files are listed without --exclude-standard: the parent repo's .gitignore starts with `*`,
// so with it a new file under src/ would be hidden and never reported.
// Limit: needs git and the history that contains ca42573 (a shallow clone fails with a clear message).
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const baseline = 'ca42573';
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

test('commit ' + baseline + ' is in the history', () => {
  const found = spawnSync('git', ['cat-file', '-e', baseline + '^{commit}'], { cwd: root });
  assert.equal(found.status, 0, 'commit ' + baseline + ' is not available (no git, or a shallow clone); this check needs the full history');
});

test('no runtime file changed since ' + baseline + ', and none is untracked', () => {
  assert.equal(git(['diff', '--name-only', baseline, '--', ...runtimePaths]), '', 'runtime files changed since ' + baseline);
  assert.equal(git(['ls-files', '--others', '--', ...runtimePaths]), '', 'untracked files in runtime paths');
});

test('no test file that existed at ' + baseline + ' is deleted, modified, renamed or retyped (except the floors)', () => {
  const diff = git(['diff', '--no-renames', '--diff-filter=DMRT', '--name-status', baseline, '--', 'tests', ':(exclude)' + floorsFile]);
  assert.equal(diff, '', 'prior test files changed:\n' + diff);
});

test('each count floor is at or above its value at ' + baseline, () => {
  const before = JSON.parse(git(['show', baseline + ':./' + floorsFile]));
  const now = JSON.parse(fs.readFileSync(path.join(root, floorsFile), 'utf8'));
  for (const [group, floor] of Object.entries(before)) {
    assert.ok(Number.isInteger(now[group]) && now[group] >= floor, group + ': ' + now[group] + ' is below ' + floor);
  }
});
