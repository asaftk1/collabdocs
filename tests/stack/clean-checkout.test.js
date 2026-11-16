// AC6 (FR1-FR4): the test suite exists and runs from a clean checkout of the committed repository.
// Clones the committed state, installs dependencies with `npm ci`, starts the clone's own isolated
// stack (own project name and port, never the defaults) and runs `npm run test:docs` (AC9) and
// `npm run test:api` there.
// FR1-FR4 coverage itself comes from AC1-AC4 (deploy, persistence, concurrency, health tests); this test
// proves the suite is runnable by someone who only has the repository. It does not repeat `npm test`.
// It tests the COMMITTED state, so it needs the files committed.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { run, projectDir, workosFakeEnv } = require('../helpers/compose');

const projectName = 'collabdocs-clean';
const port = '3200';

test('npm ci, npm run test:docs and npm run test:api pass in a fresh clone of the committed repository', { timeout: 15 * 60 * 1000 }, async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'collabdocs-clean-'));
  const backups = path.join(tmp, 'backups');
  fs.mkdirSync(backups);
  const top = (await run('git', ['rev-parse', '--show-toplevel'])).stdout.trim();
  const branch = (await run('git', ['rev-parse', '--abbrev-ref', 'HEAD'])).stdout.trim();
  const dir = path.join(tmp, 'repo', path.relative(top, projectDir));
  const env = {
    ...process.env,
    // Phase 2e: the clone's stack runs in WorkOS mode against the fake WorkOS, like the main test stack.
    ...workosFakeEnv(port),
    COMPOSE_PROJECT_NAME: projectName,
    HTTP_PORT: port,
    PROMETHEUS_PORT: '',
    ALERTMANAGER_PORT: '',
    GRAFANA_PORT: '',
    POSTGRES_PASSWORD: 'cleanpw',
    BACKUP_DIR: backups,
    BACKUP_UID: String(process.getuid()),
    BACKUP_GID: String(process.getgid())
  };
  // This file runs under `node --test`; the variable below makes a nested `node --test` print nothing.
  delete env.NODE_TEST_CONTEXT;
  const base = 'http://localhost:' + port;
  try {
    await run('git', ['clone', '--quiet', '--branch', branch, top, path.join(tmp, 'repo')]);
    assert.ok(fs.existsSync(path.join(dir, 'package.json')), 'the clone contains the project');
    assert.ok(!fs.existsSync(path.join(dir, 'node_modules')), 'the checkout starts without node_modules');
    await run('npm', ['ci'], { cwd: dir, env });
    const docs = await run('npm', ['run', 'test:docs'], { cwd: dir, env });
    assert.match(docs.stdout, /^# fail 0$/m, 'test:docs in the clone');
    assert.match(docs.stdout, /^# pass [1-9]\d*$/m, 'test:docs in the clone');
    await run('docker', ['compose', 'up', '-d', '--build', '--wait'], { cwd: dir, env });
    const result = await run('npm', ['run', 'test:api'], {
      cwd: dir,
      env: { ...env, API_BASE: base, API_URLS: base + '/_replica/app1,' + base + '/_replica/app2' }
    });
    const summary = result.stdout.split('\n').filter((l) => /^# (tests|pass|fail)/.test(l));
    console.log('test:api in the clone: ' + summary.join(', '));
    assert.match(result.stdout, /^# fail 0$/m);
    assert.match(result.stdout, /^# pass [1-9]\d*$/m);
  } finally {
    if (fs.existsSync(dir)) {
      await run('docker', ['compose', 'down', '-v', '--remove-orphans'], { cwd: dir, env }).catch(() => {});
    }
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
