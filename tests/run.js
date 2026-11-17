// `npm test`: runs the unit tests first (Phase 3, no infrastructure; a failure stops the run before any
// stack starts), then the document tests (AC9, no stack), brings up an isolated stack, runs the api tests
// against it through nginx, then the load test (its own stack), then the stack tests.
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const { compose, env, baseUrl, backupDir } = require('./helpers/compose');

function node(args, extraEnv) {
  return new Promise((resolve) => {
    const child = spawn('node', args, { stdio: 'inherit', env: { ...env, ...extraEnv } });
    child.on('exit', (code) => resolve(code));
  });
}

// NFR2 (P3-A): the unit suite's time is printed and recorded; a generous limit fails the run, so timing
// noise does not make it flaky.
const unitLimitMs = 30000;

async function unitSuite() {
  const start = Date.now();
  const code = await node(['--test', 'tests/unit/*.test.js'], {});
  const ms = Date.now() - start;
  console.log(`unit suite: ${(ms / 1000).toFixed(1)} s (limit ${unitLimitMs / 1000} s)`);
  if (ms > unitLimitMs) {
    console.error('unit suite exceeded its time limit (NFR2)');
    return 1;
  }
  // A run killed by a signal has no exit code; it counts as a failure.
  return code === 0 ? 0 : 1;
}

async function main() {
  const unitCode = await unitSuite();
  if (unitCode) {
    process.exit(unitCode);
  }
  let code = 1;
  try {
    const docsCode = await node(['--test', 'tests/docs/*.test.js'], {});
    await compose(['up', '-d', '--build', '--wait']);
    const apiCode = await node(['--test', 'tests/api/*.test.js'], {
      API_BASE: baseUrl,
      API_URLS: baseUrl + '/_replica/app1,' + baseUrl + '/_replica/app2'
    });
    // The load test brings up and removes its own isolated stack (project collabdocs-load, port 3195).
    const loadCode = await node(['--test', 'tests/load/load.test.js'], {});
    const stackCode = await node(['--test', '--test-concurrency=1', 'tests/stack/*.test.js'], {});
    code = docsCode || apiCode || loadCode || stackCode;
  } finally {
    await compose(['down', '-v', '--remove-orphans']).catch((err) => console.error(err.message));
    fs.rmSync(backupDir, { recursive: true, force: true });
  }
  process.exit(code);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
