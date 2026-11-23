// Phase 5 AC6 guard (P5-D6, replaces tests/unit/phase3-tests-unchanged.test.js): every file in tests/ that
// existed at the last commit before Phase 5 (91fe0fd), the runner tests/run.js included, is byte-identical to
// it, except the allow-list below, which names the kind of change allowed (deleted, modified, floors). This
// re-freezes the files the Phase 3 allow-list had opened, in their 91fe0fd state. The `scripts` of
// package.json are unchanged too, and no test file skips, marks todo or runs only some tests.
// P5-D6 amendment (2026-11-22): the 5a characterization files, written after 91fe0fd, are pinned by sha256.
// The Phase 1-2 guard (prior-tests-unchanged.test.js, baseline 296990d) is separate and untouched.
// Limit: needs git and the history that contains 91fe0fd (a shallow clone fails with a clear message).
const { test } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const baseline = '91fe0fd';
const root = path.join(__dirname, '..', '..');

// Approved allow-list (P5-D6). "deleted": the file must be absent. "modified": excluded from the byte check,
// for its reason only. "floors": each floor may only rise against the baseline.
const deleted = {
  'tests/unit/architecture.test.js': 'merged into tests/unit/layers.test.js, claims unchanged (P5-D5)',
  'tests/unit/domain-boundary.test.js': 'merged into tests/unit/layers.test.js, claims unchanged (P5-D5)',
  'tests/unit/layer-rules.test.js': 'merged into tests/unit/layers.test.js, claims unchanged (P5-D5)',
  'tests/unit/phase3-tests-unchanged.test.js': 'replaced by this guard (P5-D6)'
};
const modified = {
  'tests/fakes/test-app.js': 'builds the application and passes it in createApp(deps) and to the real-time handlers, as server.js does (P5-D5 W1, 5c and 5d)',
  'tests/unit/public-collision.test.js': 'its createApp call gets the deps of P5-D5 W1, claim unchanged'
};
const floorsFile = 'tests/test-counts.json';

// P5-D6 amendment (2026-11-22): the 5a characterization tests (P5-D2) prove the Phase 5 move changed no byte,
// so they may not change during Phase 5 either. Content hashes, since they did not exist at the baseline.
const pinned = {
  'tests/unit/golden-shapes.test.js': '380aafe2c36f92328c2af2cdc7df948f2e657ec224958a74c1c2bf69173ce0f3',
  'tests/unit/key-pins.test.js': 'c9f6289c9e2b5add3aefce3b2f39f7ede51bea68764c78b7644e96a2650f7038'
};

// The one named exception to the skip check (4a point A): the opt-in staging group skips itself when the
// WorkOS keys are missing on purpose, and it is not part of `npm test`.
const skipException = {
  'tests/workos/staging.test.js': 'opt-in staging group (npm run test:workos); skips itself without keys; not part of npm test'
};

function git(args) {
  return spawnSync('git', args, { cwd: root, encoding: 'utf8' });
}
const atBaseline = (file) => git(['cat-file', '-e', baseline + ':./' + file]).status === 0;

test('Phase 1-4 test files and the runner are unchanged since ' + baseline + ', except the allow-list', () => {
  assert.equal(git(['cat-file', '-e', baseline + '^{commit}']).status, 0, 'commit ' + baseline + ' is not available (no git, or a shallow clone)');
  const listed = [...Object.keys(deleted), ...Object.keys(modified), floorsFile];
  for (const file of listed) assert.ok(atBaseline(file), 'allow-list entry did not exist at ' + baseline + ': ' + file);
  const excludes = listed.map((file) => ':(exclude)' + file);
  const diff = git(['diff', '--no-renames', '--diff-filter=DMRT', '--name-status', baseline, '--', 'tests', ...excludes]);
  assert.equal(diff.status, 0, diff.stderr);
  assert.equal(diff.stdout, '', 'test files changed outside the allow-list:\n' + diff.stdout);
});

test('the "deleted" entries are absent', () => {
  const present = Object.keys(deleted).filter((file) => fs.existsSync(path.join(root, file)));
  assert.deepEqual(present, []);
});

test('each count floor only rises against ' + baseline, () => {
  const old = git(['show', baseline + ':./' + floorsFile]);
  assert.equal(old.status, 0, old.stderr);
  const before = JSON.parse(old.stdout);
  const now = JSON.parse(fs.readFileSync(path.join(root, floorsFile), 'utf8'));
  for (const [group, floor] of Object.entries(before)) {
    assert.ok(Number.isInteger(now[group]) && now[group] >= floor, group + ': ' + now[group] + ' is below ' + floor);
  }
});

test('the 5a characterization files match their pinned sha256 (P5-D6 amendment)', () => {
  for (const [file, hash] of Object.entries(pinned)) {
    const full = path.join(root, file);
    assert.ok(fs.existsSync(full), 'pinned file missing: ' + file);
    // Line endings normalized, so a checkout with core.autocrlf=true does not fail falsely.
    const text = fs.readFileSync(full, 'utf8').replace(/\r\n/g, '\n');
    assert.equal(crypto.createHash('sha256').update(text).digest('hex'), hash, 'pinned file changed: ' + file);
  }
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
