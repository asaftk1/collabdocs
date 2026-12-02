// 2f-4 (P2-F1, P2-F3; NFR2): load on the collaborative sync and persist path, at two targets reported separately.
//   - 100 updates/s: asserts p95 edit-to-peer < 500 ms across both replicas, and that every update was acknowledged.
//   - 400 updates/s (the design peak): ASSERTED since 2026-12-02 as the NFR4 evidence (architect decision, P2-F1 amendment 2f-4b):
//     the socket path is the main write path, so NFR4 is judged here, not on the PUT 400/s test (which stays report-only).
//     Same assertions as 100/s: p95 edit-to-peer < 500 ms, no refusal, no persist error, most updates timed.
// Each document has a sender on app1 and a peer on app2 (the other replica, so the persist tick and the Redis relay are both
// in the path); the sender appends one character per tick. Reported per run: edit-to-peer p50/p95/max, the persist count and
// the ydoc bytes per persist (collab_persist_ydoc_bytes), the persist errors, and the WAL bytes written by Postgres.
// Isolated stack: project collabdocs-load-collab, port 3196, its own temp BACKUP_DIR; any other stack is untouched.
// The generator runs on the same machine as the stack, so the figures are conservative and not a production figure.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { run, workosFakeEnv } = require('../helpers/compose');
const { register, rawCall } = require('../helpers/http');
const { closeAll } = require('../helpers/realtime');
const { openClient } = require('../helpers/collab-client');

const PROJECT = 'collabdocs-load-collab';
const PORT = '3196';
const BASE = 'http://localhost:' + PORT;
const WARMUP_MS = 3000;
const MEASURE_MS = 30000;
const P95_LIMIT_MS = 500;

const backupDir = fs.mkdtempSync(path.join(os.tmpdir(), 'collabdocs-load-collab-backups-'));
const env = {
  ...process.env,
  ...workosFakeEnv(PORT),
  COMPOSE_PROJECT_NAME: PROJECT,
  HTTP_PORT: PORT,
  PROMETHEUS_PORT: '',
  ALERTMANAGER_PORT: '',
  GRAFANA_PORT: '',
  POSTGRES_PASSWORD: 'loadpw',
  BACKUP_DIR: backupDir,
  BACKUP_UID: String(process.getuid()),
  BACKUP_GID: String(process.getgid())
};
delete env.NODE_TEST_CONTEXT;
const compose = (args, options) => run('docker', ['compose', ...args], { env, ...options });
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const percentile = (values, p) => {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted.length ? sorted[Math.max(0, Math.ceil((p / 100) * sorted.length) - 1)] : null;
};
const r1 = (v) => (v === null ? null : Math.round(v * 10) / 10);

async function persistMetrics() {
  const { stdout } = await compose(['exec', '-T', 'app1', 'node', '-e',
    "fetch('http://127.0.0.1:3000/metrics/prometheus').then((r) => r.text()).then((t) => process.stdout.write(t))"]);
  const num = (re) => Number((re.exec(stdout) || [0, 0])[1]);
  return {
    count: num(/^collab_persist_ydoc_bytes_count (\d+)/m),
    bytes: num(/^collab_persist_ydoc_bytes_sum (\d+)/m),
    errors: num(/^collab_persist_total\{result="error"\} (\d+)/m),
    cas: num(/^collab_persist_cas_retries_total (\d+)/m)
  };
}

async function walBytes() {
  const sql = "SELECT pg_wal_lsn_diff(pg_current_wal_lsn(), '0/0')::bigint";
  const { stdout } = await compose(['exec', '-T', 'db', 'sh', '-c', `psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -At -c "${sql}"`]);
  return Number(stdout.trim());
}

// `docs` senders on app1 each append one character every `intervalMs`; `docs` peers on app2 time the arrival.
async function runLoad(docs, intervalMs) {
  const user = await register(BASE);
  const pairs = [];
  for (let i = 0; i < docs; i++) {
    const doc = (await rawCall(BASE, 'POST', '/api/docs', { body: { title: 'collab load ' + i }, cookie: user.cookie })).body;
    const sender = await openClient(BASE + '/_replica/app1', user.cookie, doc.id);
    const peer = await openClient(BASE + '/_replica/app2', user.cookie, doc.id);
    const pair = { sender, peer, sentAt: [], arrived: [], refused: 0 };
    peer.doc.on('update', () => {
      const now = performance.now();
      while (pair.arrived.length < pair.sentAt.length && peer.text.length > pair.arrived.length) pair.arrived.push(now);
    });
    pairs.push(pair);
  }
  const before = { m: await persistMetrics(), wal: await walBytes() };
  const t0 = performance.now();
  let stopped = false;
  const lags = [];
  const loops = pairs.map((pair, i) => (async () => {
    // offsets spread the documents evenly over one interval
    await sleep((i / docs) * intervalMs);
    for (let k = 0; !stopped; k++) {
      const due = t0 + (i / docs) * intervalMs + k * intervalMs;
      await sleep(Math.max(0, due - performance.now()));
      lags.push(performance.now() - due);
      pair.sentAt.push(performance.now());
      pair.sender.type('x');
    }
  })());
  await sleep(WARMUP_MS + MEASURE_MS);
  stopped = true;
  await Promise.all(loops);
  await sleep(3000); // the last updates and the last persist ticks
  const after = { m: await persistMetrics(), wal: await walBytes() };
  const latencies = [];
  let sent = 0;
  let acked = 0;
  for (const pair of pairs) {
    sent += pair.sentAt.length;
    acked += pair.sender.acks.filter((a) => a.ok === true).length;
    pair.refused = pair.sender.acks.filter((a) => a.ok !== true).length;
    pair.sentAt.forEach((at, k) => {
      if (at - t0 >= WARMUP_MS && pair.arrived[k] !== undefined) latencies.push(pair.arrived[k] - at);
    });
  }
  const persists = after.m.count - before.m.count;
  const result = {
    updatesPerSecond: Math.round(sent / ((WARMUP_MS + MEASURE_MS) / 1000)),
    sent, acked, refused: sent - acked, measured: latencies.length,
    p50: r1(percentile(latencies, 50)), p95: r1(percentile(latencies, 95)), max: r1(Math.max(...latencies)),
    timerLagP95: r1(percentile(lags, 95)),
    persists, ydocBytesPerPersist: persists ? Math.round((after.m.bytes - before.m.bytes) / persists) : null,
    persistErrors: after.m.errors - before.m.errors, casRetries: after.m.cas - before.m.cas,
    walBytes: after.wal - before.wal
  };
  closeAll();
  return result;
}

test.before(async () => {
  await compose(['down', '-v', '--remove-orphans']);
  await compose(['up', '-d', '--build', '--wait'], { timeout: 600000 });
});

test.after(async () => {
  closeAll();
  await compose(['down', '-v', '--remove-orphans']).catch((err) => console.error(err.message));
  fs.rmSync(backupDir, { recursive: true, force: true });
});

test('collab: 100 updates/s across both replicas, p95 edit-to-peer < 500 ms, every update acknowledged', { timeout: 5 * 60 * 1000 }, async () => {
  const r = await runLoad(20, 200); // 20 documents x 5 updates/s
  console.log('COLLAB LOAD 100/s ' + JSON.stringify(r));
  assert.equal(r.refused, 0, 'no update was refused');
  assert.equal(r.persistErrors, 0, 'no persist failed');
  assert.ok(r.measured > r.sent * 0.5, 'most updates were timed');
  assert.ok(r.p95 < P95_LIMIT_MS, 'p95 ' + r.p95 + ' ms');
});

test('collab: 400 updates/s (design peak, NFR4): p95 edit-to-peer < 500 ms, every update acknowledged', { timeout: 5 * 60 * 1000 }, async () => {
  const r = await runLoad(40, 100); // 40 documents x 10 updates/s
  console.log('COLLAB LOAD 400/s (NFR4) ' + JSON.stringify(r));
  assert.ok(r.sent > 0 && r.refused === 0, 'the run completed with every update acknowledged');
  assert.equal(r.persistErrors, 0, 'no persist failed');
  assert.ok(r.measured > r.sent * 0.5, 'most updates were timed');
  assert.ok(r.p95 < P95_LIMIT_MS, 'p95 ' + r.p95 + ' ms');
});
