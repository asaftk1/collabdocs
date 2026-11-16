const { execFile } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const projectDir = path.join(__dirname, '..', '..');

// The isolated stack writes its dumps to a temp directory (not ./backups). The path is fixed per
// user so that tests/run.js and every stack test process agree on it; run.js removes it at the end.
const backupDir = path.join(os.tmpdir(), 'collabdocs-test-backups-' + process.getuid());
fs.mkdirSync(backupDir, { recursive: true });

// Phase 2e (P2-E3, P2-E13): test stacks sign in through the fake WorkOS (tests/compose.test.yml), never
// through the real WorkOS and never with real keys. `port` is the stack's HTTP_PORT.
function workosFakeEnv(port) {
  return {
    COMPOSE_FILE: ['docker-compose.yml', 'tests/compose.test.yml'].join(path.delimiter),
    WORKOS_API_URL: 'http://fake-workos:4000',
    WORKOS_API_KEY: 'sk_test_fake',
    WORKOS_CLIENT_ID: 'client_fake',
    PUBLIC_ORIGIN: 'http://localhost:' + port
  };
}

// Isolated test stack by default, so a developer's running stack and its volume are never touched.
const testPort = process.env.HTTP_PORT || '3180';
const env = {
  ...process.env,
  ...workosFakeEnv(testPort),
  COMPOSE_PROJECT_NAME: process.env.COMPOSE_PROJECT_NAME || 'collabdocs-test',
  HTTP_PORT: testPort,
  POSTGRES_PASSWORD: process.env.POSTGRES_PASSWORD || 'testpw',
  // The test stack sweeps every 2 s instead of 60 s so the B2 sweep test does not wait a minute.
  SESSION_SWEEP_MS: process.env.SESSION_SWEEP_MS || '2000',
  // Monitoring UIs on random host ports, so test stacks never collide with a running dev stack.
  PROMETHEUS_PORT: '',
  ALERTMANAGER_PORT: '',
  GRAFANA_PORT: '',
  BACKUP_DIR: backupDir,
  BACKUP_UID: process.env.BACKUP_UID || String(process.getuid()),
  BACKUP_GID: process.env.BACKUP_GID || String(process.getgid())
};

const baseUrl = 'http://localhost:' + env.HTTP_PORT;

function run(command, args, options = {}) {
  return new Promise((resolve, reject) => {
    execFile(
      command,
      args,
      { cwd: options.cwd || projectDir, env: options.env || env, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, timeout: options.timeout || 600000 },
      (err, stdout, stderr) => {
        if (err) {
          err.message += '\n' + stdout + '\n' + stderr;
          return reject(err);
        }
        resolve({ stdout, stderr });
      }
    );
  });
}

function compose(args, options) {
  return run('docker', ['compose', ...args], options);
}

const up = () => compose(['up', '-d', '--build', '--wait']);

// Every failover test starts from a freshly created stack, so nginx has no failure state
// left over from an earlier test and each test is independent.
async function freshStack() {
  await compose(['down']);
  await up();
}

async function inspect(service, format) {
  const { stdout } = await compose(['ps', '-a', '-q', service]);
  const id = stdout.trim().split('\n')[0];
  const out = await run('docker', ['inspect', '-f', format, id]);
  return out.stdout.trim();
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function waitFor(check, timeoutMs, intervalMs = 250) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    if (await check()) {
      return Date.now() - start;
    }
    await sleep(intervalMs);
  }
  return null;
}

async function status(url, options) {
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(8000), ...options });
    await res.arrayBuffer();
    return res.status;
  } catch (err) {
    return 0;
  }
}

module.exports = { compose, run, up, freshStack, inspect, sleep, waitFor, status, env, baseUrl, projectDir, backupDir, workosFakeEnv };
