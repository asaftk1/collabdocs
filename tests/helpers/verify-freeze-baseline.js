// One-time, reproducible check for P2-F2 (E2): moving the freeze baseline to the last commit before sub-phase
// 2f loses no protection. Run: node tests/helpers/verify-freeze-baseline.js
//  1. The paths the old Phase 1-2 guard covered, compared between its baseline (da63006) and the new baseline:
//     the diff must be empty (no file was changed, deleted or renamed since).
//  2. Every file the old Phase 4 guard (baseline 0b49262) covered, between 0b49262 and the new baseline: only the
//     files that guard allowed to change (its own allow-list) may differ.
// Exit code 0 when both hold; the output is recorded in the decision log (P2-F2).
const { spawnSync } = require('node:child_process');
const path = require('node:path');

const root = path.join(__dirname, '..', '..');
const newBaseline = 'f618152e91fff880634c69187da5ec43c4941e9f';
const phase12Paths = ['tests/api', 'tests/stack', 'tests/load', 'tests/docs', 'tests/helpers', 'tests/compose.test.yml', 'tests/workos'];
// The old Phase 4 guard's allow-list (P5-D6): deleted or modified files, and the floors file.
const phase4Allowed = [
  'tests/unit/architecture.test.js', 'tests/unit/domain-boundary.test.js', 'tests/unit/layer-rules.test.js',
  'tests/unit/phase3-tests-unchanged.test.js', 'tests/fakes/test-app.js', 'tests/unit/public-collision.test.js',
  'tests/test-counts.json'
];

function diff(from, to, paths) {
  const result = spawnSync('git', ['diff', '--relative', '--no-renames', '--diff-filter=DMRT', '--name-status', from, to, '--', ...paths], { cwd: root, encoding: 'utf8' });
  if (result.status !== 0) throw new Error(result.stderr);
  return result.stdout.split('\n').filter(Boolean);
}

let ok = true;
const first = diff('da63006', newBaseline, phase12Paths);
console.log('1. da63006 -> ' + newBaseline.slice(0, 7) + ' on the Phase 1-2 guard paths: ' + (first.length === 0 ? 'no file differs' : 'DIFFERS:\n   ' + first.join('\n   ')));
if (first.length) ok = false;
const second = diff('0b49262', newBaseline, ['tests']).filter((line) => !phase4Allowed.includes(line.split('\t')[1]));
console.log('2. 0b49262 -> ' + newBaseline.slice(0, 7) + ' on tests/, outside the old Phase 4 allow-list: ' + (second.length === 0 ? 'no file differs' : 'DIFFERS:\n   ' + second.join('\n   ')));
if (second.length) ok = false;
console.log(ok ? 'RESULT: the new baseline protects everything the old guards protected.' : 'RESULT: protection would be lost; do not adopt the new baseline.');
process.exit(ok ? 0 : 1);
