// `npm test`: runs the document tests (AC9, no stack), brings up an isolated stack, runs the api tests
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

async function main() {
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
