// AC1 (FR1, NFR5): a clean machine becomes a working instance by following the README only, in under 10 minutes.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { run, projectDir, status, workosFakeEnv } = require('../helpers/compose');
const { api } = require('../helpers/http');

const limitMs = 10 * 60 * 1000;
const port = '3190';
const projectName = 'collabdocs-deploy';

// DEPLOY_SOURCE=clone    (default): real `git clone` of the committed repository.
// DEPLOY_SOURCE=worktree: copies the working tree (without node_modules, data, .env, backups);
//                         use it only while the files are not committed yet.
const source = process.env.DEPLOY_SOURCE || 'clone';

function readDeployBlock() {
  const readme = fs.readFileSync(path.join(projectDir, 'README.md'), 'utf8');
  const match = readme.match(/<!-- deploy:start -->\s*```bash\n([\s\S]*?)```\s*<!-- deploy:end -->/);
  assert.ok(match, 'README.md has a block between <!-- deploy:start --> and <!-- deploy:end -->');
  return match[1];
}

test('README deploy procedure works on a clean machine in under 10 minutes', { timeout: limitMs + 120000 }, async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'collabdocs-deploy-'));
  // Phase 2e (P2-E13, W3): WorkOS is required. The deployed stack signs in through the fake WorkOS (the test
  // Compose file and the fake's URL); the two WorkOS values come from .env, written in the README's
  // "edit .env" step below, exactly where a new user puts the values from the WorkOS dashboard.
  const env = { ...process.env, ...workosFakeEnv(port), COMPOSE_PROJECT_NAME: projectName, HTTP_PORT: port, PROMETHEUS_PORT: '', ALERTMANAGER_PORT: '', GRAFANA_PORT: '' };
  delete env.POSTGRES_PASSWORD; // must come from .env, exactly as a new user gets it
  delete env.WORKOS_API_KEY;
  delete env.WORKOS_CLIENT_ID;
  const top = (await run('git', ['rev-parse', '--show-toplevel'])).stdout.trim();
  const branch = (await run('git', ['rev-parse', '--abbrev-ref', 'HEAD'])).stdout.trim();
  let lines = readDeployBlock().split('\n').filter((l) => l.trim() && !l.trim().startsWith('#'));
  const stackDir = path.join(tmp, 'collabdocs-repo', 'projects', 'CollabDocs');
  const started = Date.now();
  try {
    if (source === 'worktree') {
      lines = lines.filter((l) => !l.startsWith('git clone'));
      fs.cpSync(projectDir, stackDir, {
        recursive: true,
        filter: (src) => !['node_modules', 'data', '.env', 'backups', '.git'].includes(path.basename(src))
      });
    } else {
      lines = lines.map((l) => (l.startsWith('git clone') ? l.replace('<REPO_URL>', top).replace('<BRANCH>', branch) : l));
    }
    // The README tells the operator to set POSTGRES_PASSWORD (empty in .env.example) before the start
    // command; the test plays that step by editing .env right after it is created.
    lines = lines.flatMap((l) =>
      l.startsWith('cp .env.example .env')
        ? [
            l,
            "sed -i 's/^POSTGRES_PASSWORD=.*/POSTGRES_PASSWORD=deploytestpw/' .env",
            "sed -i 's/^WORKOS_API_KEY=.*/WORKOS_API_KEY=sk_test_fake/; s/^WORKOS_CLIENT_ID=.*/WORKOS_CLIENT_ID=client_fake/' .env"
          ]
        : [l]
    );
    await run('bash', ['-e', '-c', lines.join('\n')], { cwd: tmp, env });
    const elapsed = Date.now() - started;
    console.log('deploy (' + source + ') took ' + Math.round(elapsed / 1000) + ' s');
    assert.ok(elapsed < limitMs, 'deployment took ' + elapsed + ' ms');

    const base = 'http://localhost:' + port;
    assert.equal(await status(base + '/'), 200);
    const client = api(base);
    const created = await client.post('/api/docs', { title: 'deployed' });
    assert.equal(created.status, 201);
    const saved = await client.put('/api/docs/' + created.body.id, { content: 'works', version: 1 });
    assert.equal(saved.status, 200);
    assert.equal((await client.get('/api/docs/' + created.body.id)).body.content, 'works');
  } finally {
    if (fs.existsSync(stackDir)) {
      await run('docker', ['compose', 'down', '-v', '--remove-orphans'], { cwd: stackDir, env }).catch(() => {});
    }
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
