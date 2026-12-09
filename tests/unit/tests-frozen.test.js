// P2-F2 guard (sub-phase 2f): ONE guard and ONE baseline for the frozen tests. It replaces
// tests/unit/prior-tests-unchanged.test.js (Phase 1-2, baseline da63006) and
// tests/unit/phase4-tests-unchanged.test.js (baseline 0b49262). Every file under tests/ that existed at the
// baseline commit is byte-identical to it, except the allow-list below. The baseline is the last commit before
// any 2f change (a commit cannot hold its own hash, so the baseline is an earlier commit).
// Allow-list kinds: "deleted" (the file must be absent), "modified" (excluded from the byte check, each with
// its reason, and it may not lose tests below `minTests`), pinned sha256 files, floors that only rise, and
// the old guards' rules: no skip / todo / only, and the package.json scripts unchanged (additions are named).
// The allow-list is complete for the whole of 2f: a file is listed when P2-F2 says it changes meaning, and
// the 2f-6 re-freeze closes the list again (P2-F2 "Revisit when").
// Limit: needs git and the history that contains the baseline (a shallow clone fails with a clear message).
const { test } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const baseline = 'f618152e91fff880634c69187da5ec43c4941e9f';
const root = path.join(__dirname, '..', '..');

// "deleted": the file must be absent.
const deleted = {
  'tests/unit/prior-tests-unchanged.test.js': 'replaced by this guard (P2-F2, E2)',
  'tests/unit/phase4-tests-unchanged.test.js': 'replaced by this guard (P2-F2, E2)'
};

// "modified": excluded from the byte check. `minTests` (default: the count at the baseline) is the fewest
// tests the file may hold; `mayDelete` allows the file to be absent (retired and replaced in 2f-5).
const modified = {
  // path-only changes after the docs move (P2-F2), and the re-scope of the Phase 6 guard
  'tests/docs/sla.test.js': { reason: 'reads architecture-decisions.md from docs/ (docs move, P2-F2)' },
  'tests/docs/phase6-adrs.test.js': { reason: 'reads architecture-decisions.md from docs/ (docs move, P2-F2)' },
  'tests/docs/phase6-analysis.test.js': { reason: 'reads phase6-analysis.md from docs/ (docs move, P2-F2)' },
  'tests/docs/phase6-roadmap.test.js': { reason: 'reads scaling-roadmap.md from docs/ (docs move, P2-F2)' },
  'tests/stack/deploy.test.js': { reason: 'path-only: the project moved to the repository root when it was extracted from the monorepo' },
  'tests/docs/phase6-no-runtime-change.test.js': { reason: 're-scoped to the closed range 5287789..f618152: Phase 6 changed no runtime, later commits are outside Phase 6 (P2-F2)' },
  // additive edits to shared fakes, helpers and contract files (P2-F1 a, D5)
  'tests/helpers/application.js': { reason: 'adds a fake collab to deps (D5, additive)' },
  'tests/fakes/memory-storage.js': { reason: 'ydoc on the in-memory storage (P2-F1 a, additive)' },
  'tests/fakes/memory-realtime.js': { reason: 'sync and update methods on the in-memory gateway (P2-F1 c, additive)' },
  'tests/fakes/test-app.js': { reason: 'passes the fake collab to createApplication (P5-D6 allow-list, kept)' },
  'tests/contract/documents.contract.js': { reason: 'ydoc cases in the storage contract (P2-F1 a, additive)' },
  'tests/run.js': { reason: 'additive: the load group also runs collab-persist.test.js (2f-4)' },
  'tests/unit/route-shape.test.js': { reason: 'additive: U16-U19 per PL-2(a)' },
  'tests/unit/layers.test.js': { reason: 'learns the single yjs import site (AC-F12)' },
  'tests/unit/public-collision.test.js': { reason: 'its createApp call gets the collab dependency (P5-D6 allow-list, kept)' },
  // replaced or re-expressed in 2f-4 / 2f-5 (P2-F2 lists)
  'tests/helpers/editor.js': { reason: 'the vm harness of the old page is replaced (P2-F2)', minTests: 0, mayDelete: true },
  'tests/helpers/realtime.js': { reason: 'records the update events instead of edit (P2-F2)' },
  'tests/api/ui-contract.test.js': { reason: 'old conflict and draft page tests replaced by the new editor tests (P2-F2)', minTests: 0, mayDelete: true },
  'tests/api/ui-realtime.test.js': { reason: 'R1-R6 tests replaced by the convergence tests (P2-F2)', minTests: 0, mayDelete: true },
  'tests/api/ui-phase4.test.js': { reason: 'R7, R8, R9 and R6b re-expressed; the share.html test stays (P2-F2)', minTests: 1 },
  'tests/api/ui-auth.test.js': { reason: 'imports the replaced editor helper (P2-F2)' },
  'tests/api/realtime.test.js': { reason: 'edit relay tests replaced by update tests; the p95 threshold stays 500 ms (P2-F2, NFR2)', minTests: 1 },
  'tests/api/realtime-auth.test.js': { reason: 'the edit relay test is replaced by the update version (P2-F2)', minTests: 3 },
  'tests/api/revisions.test.js': { reason: 'the other-tabs part becomes convergence plus the banner (P2-F2)' },
  'tests/unit/realtime-handlers.test.js': { reason: 'the edit relay and validation tests are replaced (P2-F2)', minTests: 7 },
  'tests/unit/realtime-phase4.test.js': { reason: 'the edit relay test is replaced (P2-F2)', minTests: 6 },
  'tests/unit/ui-save-status.test.js': { reason: 'replaced by the save-status rule of PL-6 (P2-F2)', minTests: 0, mayDelete: true },
  'tests/unit/ui-delete.test.js': { reason: 're-expressed on the new harness, same claims (P2-F2)' },
  'tests/unit/ui-standards.test.js': { reason: 'UI-D7 (dark mode): the colour-token check accepts the one :root block inside the dark media query (UI side task, approved by the architect)' },
  'tests/stack/auth.test.js': { reason: 'relays update events instead of edit with the database down (P2-F2)' },
  'tests/stack/co-edit-two-users.test.js': { reason: 'rewritten: persists bump version, the live-typing assertions change (P2-F2)' },
  'tests/stack/realtime-redis-degraded.test.js': { reason: 'event names; adds the sync repair after Redis returns (P2-F2)' },
  'tests/stack/access-live-phase4.test.js': { reason: 'event names (P2-F2)' },
  'tests/stack/failover.test.js': { reason: 'the real-time test uses the update events (P2-F2)' },
  'tests/stack/monitoring.test.js': { reason: 'four alert rules instead of three: CollabPersistFailing (P2-F2)' }
};

const floorsFile = 'tests/test-counts.json';

// The 5a characterization files are pinned by content hash (P5-D6 amendment, kept).
const pinned = {
  'tests/unit/golden-shapes.test.js': '380aafe2c36f92328c2af2cdc7df948f2e657ec224958a74c1c2bf69173ce0f3',
  'tests/unit/key-pins.test.js': 'c9f6289c9e2b5add3aefce3b2f39f7ede51bea68764c78b7644e96a2650f7038'
};

// The one named exception to the skip check (4a point A): the opt-in staging group skips itself when the
// WorkOS keys are missing on purpose, and it is not part of `npm test`.
const skipException = {
  'tests/workos/staging.test.js': 'opt-in staging group (npm run test:workos); skips itself without keys; not part of npm test'
};

// package.json scripts: every script of the baseline is unchanged; only these may be added (P2-F2).
const allowedScriptAdditions = ['build:editor', 'test:browser'];

function git(args) {
  return spawnSync('git', args, { cwd: root, encoding: 'utf8' });
}
const atBaseline = (file) => git(['cat-file', '-e', baseline + ':./' + file]).status === 0;
const countTests = (source) => source.split('\n').filter((line) => /^\s*(test|it)\(/.test(line)).length;

test('the baseline commit is in the history', () => {
  const found = git(['cat-file', '-e', baseline + '^{commit}']);
  assert.equal(found.status, 0, 'commit ' + baseline + ' is not available (no git, or a shallow clone); this guard needs the full history');
});

test('the "deleted" entries are absent, and each existed at the baseline', () => {
  for (const file of Object.keys(deleted)) assert.ok(atBaseline(file), 'allow-list entry did not exist at the baseline: ' + file);
  const present = Object.keys(deleted).filter((file) => fs.existsSync(path.join(root, file)));
  assert.deepEqual(present, []);
});

test('every test file of the baseline is byte-identical, except the allow-list', () => {
  const listed = [...Object.keys(deleted), ...Object.keys(modified), floorsFile];
  const excludes = listed.map((file) => ':(exclude)' + file);
  const diff = git(['diff', '--no-renames', '--diff-filter=DMRT', '--name-status', baseline, '--', 'tests', ...excludes]);
  assert.equal(diff.status, 0, diff.stderr);
  assert.equal(diff.stdout, '', 'test files changed outside the allow-list:\n' + diff.stdout);
});

test('each "modified" entry existed at the baseline, carries a reason, and exists unless it may be deleted', () => {
  for (const [file, entry] of Object.entries(modified)) {
    assert.ok(atBaseline(file), 'allow-list entry did not exist at the baseline: ' + file);
    assert.ok(typeof entry.reason === 'string' && entry.reason.length > 10, 'no reason for ' + file);
    if (!entry.mayDelete) assert.ok(fs.existsSync(path.join(root, file)), 'listed file is missing: ' + file);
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

test('each count floor only rises against the baseline', () => {
  const old = git(['show', baseline + ':./' + floorsFile]);
  assert.equal(old.status, 0, old.stderr);
  const before = JSON.parse(old.stdout);
  const now = JSON.parse(fs.readFileSync(path.join(root, floorsFile), 'utf8'));
  for (const [group, floor] of Object.entries(before)) {
    assert.ok(Number.isInteger(now[group]) && now[group] >= floor, group + ': ' + now[group] + ' is below ' + floor);
  }
});

function listJs(dir) {
  return fs.readdirSync(path.join(root, dir), { withFileTypes: true }).flatMap((entry) => {
    const rel = path.posix.join(dir, entry.name);
    if (entry.isDirectory()) return listJs(rel);
    return entry.name.endsWith('.js') ? [rel] : [];
  });
}

test('no test file skips, marks todo, or runs only some tests (one named exception); the package.json scripts only gain the named additions', () => {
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
  const old = git(['show', baseline + ':./package.json']);
  assert.equal(old.status, 0, old.stderr);
  const before = JSON.parse(old.stdout).scripts;
  const now = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')).scripts;
  for (const [name, command] of Object.entries(before)) assert.equal(now[name], command, 'script changed: ' + name);
  const added = Object.keys(now).filter((name) => !(name in before));
  assert.deepEqual(added.filter((name) => !allowedScriptAdditions.includes(name)), [], 'scripts added beyond the named additions');
});

test('no source or test file is untracked or git-ignored (the parent .gitignore starts with *, so new files need git add -f)', () => {
  // Listed without --exclude-standard on purpose: with it, the parent's "*" would hide a new file.
  const others = git(['ls-files', '--others', '--', 'src', 'public', 'db', 'scripts', 'tests', 'server.js', 'package.json', 'Dockerfile', 'docker-compose.yml', 'nginx', 'monitoring']);
  assert.equal(others.status, 0, others.stderr);
  assert.equal(others.stdout, '', 'untracked or ignored files (use git add -f):\n' + others.stdout);
});

test('a modified file does not lose tests below its minimum', () => {
  for (const [file, entry] of Object.entries(modified)) {
    const full = path.join(root, file);
    if (!fs.existsSync(full)) continue; // only allowed when mayDelete (checked above)
    const old = git(['show', baseline + ':./' + file]);
    assert.equal(old.status, 0, old.stderr);
    const min = entry.minTests !== undefined ? entry.minTests : countTests(old.stdout);
    const now = countTests(fs.readFileSync(full, 'utf8'));
    assert.ok(now >= min, file + ' has ' + now + ' tests, fewer than its minimum ' + min);
  }
});
