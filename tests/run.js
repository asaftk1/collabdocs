// `npm test`: runs the unit tests first (Phase 3, no infrastructure; a failure stops the run before any
// stack starts), then the document tests (AC9, no stack), brings up an isolated stack, runs the api tests
// against it through nginx, then the load test (its own stack), then the stack tests.
// Phase 4 (P4-D7d 7d-5 (a)): each group's node:test summary is read, and the group fails when its test count
// is below its floor in tests/test-counts.json, or when it reports a failure, a skip, a todo or a
// cancellation. A glob that matches nothing, or a file that crashes before registering its tests, lowers
// the count. The floors only rise (raised at the end of a phase).
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { compose, env, baseUrl, backupDir } = require('./helpers/compose');

const floors = JSON.parse(fs.readFileSync(path.join(__dirname, 'test-counts.json'), 'utf8'));
const tapDir = fs.mkdtempSync(path.join(os.tmpdir(), 'collabdocs-tap-'));

function node(args, extraEnv) {
  return new Promise((resolve) => {
    const child = spawn('node', args, { stdio: 'inherit', env: { ...env, ...extraEnv } });
    child.on('exit', (code) => resolve(code));
  });
}

// The top-level summary lines of a TAP report (`# tests 77`); nested subtests are indented and skipped.
function summary(tapFile) {
  const text = fs.existsSync(tapFile) ? fs.readFileSync(tapFile, 'utf8') : '';
  const value = (key) => {
    const matches = [...text.matchAll(new RegExp('^# ' + key + ' (\\d+)$', 'gm'))];
    return matches.length ? Number(matches[matches.length - 1][1]) : 0;
  };
  return Object.fromEntries(['tests', 'fail', 'skipped', 'todo', 'cancelled'].map((key) => [key, value(key)]));
}

// Runs one group: the console keeps the spec report, a TAP copy goes to a file for the counts.
async function group(name, testArgs, extraEnv) {
  const tapFile = path.join(tapDir, name + '.tap');
  const start = Date.now();
  const code = await node(['--test', '--test-reporter=spec', '--test-reporter-destination=stdout',
    '--test-reporter=tap', '--test-reporter-destination=' + tapFile, ...testArgs], extraEnv);
  const seconds = ((Date.now() - start) / 1000).toFixed(1);
  const s = summary(tapFile);
  const floor = floors[name];
  const problems = [];
  if (!Number.isInteger(floor)) problems.push('no floor in tests/test-counts.json');
  if (s.tests < floor) problems.push(s.tests + ' tests, below the floor of ' + floor);
  for (const key of ['fail', 'skipped', 'todo', 'cancelled']) {
    if (s[key] > 0) problems.push(s[key] + ' ' + key);
  }
  console.log(name + ': ' + s.tests + ' tests (floor ' + floor + '), ' + seconds + ' s' + (problems.length ? ', FAILED: ' + problems.join(', ') : ''));
  // A run killed by a signal has no exit code; it counts as a failure.
  return code === 0 && problems.length === 0 ? 0 : 1;
}

// NFR2 (P3-A): the unit suite's time is printed and recorded; a generous limit fails the run, so timing
// noise does not make it flaky.
const unitLimitMs = 30000;

async function unitSuite() {
  const start = Date.now();
  const code = await group('unit', ['tests/unit/*.test.js'], {});
  const ms = Date.now() - start;
  console.log(`unit suite: ${(ms / 1000).toFixed(1)} s (limit ${unitLimitMs / 1000} s)`);
  if (ms > unitLimitMs) {
    console.error('unit suite exceeded its time limit (NFR2)');
    return 1;
  }
  return code;
}

async function main() {
  const unitCode = await unitSuite();
  if (unitCode) {
    fs.rmSync(tapDir, { recursive: true, force: true });
    process.exit(unitCode);
  }
  let code = 1;
  try {
    const docsCode = await group('docs', ['tests/docs/*.test.js'], {});
    await compose(['up', '-d', '--build', '--wait']);
    const apiCode = await group('api', ['tests/api/*.test.js'], {
      API_BASE: baseUrl,
      API_URLS: baseUrl + '/_replica/app1,' + baseUrl + '/_replica/app2'
    });
    // Each load test brings up and removes its own isolated stack (collabdocs-load port 3195, collabdocs-load-collab port 3196); one at a time.
    const loadCode = await group('load', ['--test-concurrency=1', 'tests/load/*.test.js'], {});
    const stackCode = await group('stack', ['--test-concurrency=1', 'tests/stack/*.test.js'], {});
    code = docsCode || apiCode || loadCode || stackCode;
  } finally {
    await compose(['down', '-v', '--remove-orphans']).catch((err) => console.error(err.message));
    fs.rmSync(backupDir, { recursive: true, force: true });
    fs.rmSync(tapDir, { recursive: true, force: true });
  }
  process.exit(code);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
