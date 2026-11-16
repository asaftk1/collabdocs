// AC5 (NFR1, NFR2): load test at two targets, run and reported separately.
//   - 100 writes/s: the worksheet's exercise. Asserts the AC5 thresholds.
//   - 400 writes/s: the design target (peak, phase1-decisions.md 0.3). REPORT-ONLY: it asserts only that
//     the run completed with no failed requests. The 400 target is NOT enforced by this test.
//
// Load generator: one Node process, built-in `http` with a keep-alive agent, no dependencies (7A).
// One virtual user (VU) = one document, one PUT per second and one GET every 5 s, on a fixed schedule
// (open loop: a slow server does not slow the senders down). The client measures its own timer lag;
// if it is large the numbers are not trustworthy and are reported as such.
//
// The generator runs on the same machine as the stack, so the figures are conservative (the client
// competes with the stack for CPU) and are NOT a production figure.
//
// Half of the VUs use /_replica/app1 and half /_replica/app2, so each replica's /metrics can be
// compared with the client's own numbers. This bypasses nginx's balancing: load balancing across
// replicas is NOT tested by this run (nginx is still in the path).
//
// Phase 2, NFR1: login latency. A separate run sends logins at the MVP burst rate (6/s, P2-D2: 0.6/s x 10)
// through nginx (balanced over both replicas, auth rate limit active), open loop, for 60 s, and asserts
// login p95 < 200 ms. Logins only: no write load runs at the same time.
// Phase 2e (P2-E2, NFR1 redefined): a login is the WorkOS callback (C13), against the fake WorkOS (P2-E3).
// The login redirects that create the states are made before the measured run and are not measured.
// The measured time includes the app's call to the fake WorkOS (about 1 ms on the Compose network), so it
// slightly OVERSTATES our own callback time: conservative.
//
// The stack is isolated: project collabdocs-load, port 3195, temp BACKUP_DIR. Any other stack is untouched.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { performance } = require('node:perf_hooks');
const { run, projectDir, workosFakeEnv } = require('../helpers/compose');
const { fakeCode } = require('../helpers/http');

const PROJECT = 'collabdocs-load';
const PORT = '3195';
const WARMUP_MS = 5000;
const MEASURE_MS = 60000;
const DOC_BYTES = 20 * 1024;
const GET_EVERY_MS = 5000;
const REQUEST_TIMEOUT_MS = 10000;
const METRICS_WINDOW = 1000; // the sliding window of /metrics (server.js latencyWindowSize)
const P95_LIMIT_MS = 200; // AC5 threshold for write p95 and read p95
const RATIO_LIMIT = 2; // AC5: last-10 s write p95 must stay under RATIO_LIMIT x first-10 s write p95
const LAG_LIMIT_MS = 5; // above this the client's own timing is not trustworthy (agreed with the architect)
const LOGINS_PER_SECOND = 6; // NFR1: MVP burst (P2-D2)
const LOGIN_USERS = 20;
const LOGIN_P95_LIMIT_MS = 200; // NFR1

const backupDir = fs.mkdtempSync(path.join(os.tmpdir(), 'collabdocs-load-backups-'));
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

const agent = new http.Agent({ keepAlive: true, maxSockets: 1000 });

function request(method, urlPath, body, cookie) {
  return new Promise((resolve) => {
    const payload = body === undefined ? null : Buffer.from(JSON.stringify(body));
    const started = performance.now();
    let settled = false;
    const finish = (result) => {
      if (!settled) {
        settled = true;
        resolve({ ms: performance.now() - started, ...result });
      }
    };
    const req = http.request(
      {
        host: '127.0.0.1',
        port: PORT,
        method,
        path: urlPath,
        agent,
        timeout: REQUEST_TIMEOUT_MS,
        headers: {
          ...(payload ? { 'content-type': 'application/json', 'content-length': payload.length } : {}),
          ...(cookie ? { cookie } : {})
        }
      },
      (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => {
          let json = null;
          try {
            json = JSON.parse(Buffer.concat(chunks).toString('utf8'));
          } catch (err) {
            // non-JSON body
          }
          finish({
            status: res.statusCode,
            json,
            setCookie: String(res.headers['set-cookie'] || ''),
            setCookies: res.headers['set-cookie'] || [],
            location: res.headers.location || ''
          });
        });
        res.on('error', (err) => finish({ status: 0, error: err.code || err.message }));
      }
    );
    req.on('timeout', () => {
      req.destroy(new Error('timeout'));
    });
    req.on('error', (err) => finish({ status: 0, error: err.code || err.message }));
    if (payload) {
      req.write(payload);
    }
    req.end();
  });
}

// The nginx auth rate limit answers 429 to fast bursts during setup; that is waited out here.
async function retry429(call) {
  for (let attempt = 0; attempt < 100; attempt++) {
    const res = await call();
    if (res.status !== 429) return res;
    await new Promise((r) => setTimeout(r, 200));
  }
  throw new Error('still rate limited');
}

// C12: one login redirect; returns the state and its cookie.
async function startLogin(prefix = '') {
  const res = await retry429(() => request('GET', prefix + '/api/auth/login'));
  assert.equal(res.status, 302, 'login redirect');
  const state = new URL(res.location).searchParams.get('state');
  const stateCookie = res.setCookies.map((c) => c.split(';')[0]).find((c) => c.startsWith('wos_state='));
  return { state, stateCookie };
}

const callbackPath = (prefix, email, state) =>
  `${prefix}/api/auth/callback?code=${encodeURIComponent(fakeCode({ email }))}&state=${state}`;

// A full WorkOS login through the fake (setup only, not measured); returns the session cookie.
async function workosLogin(prefix, email) {
  const { state, stateCookie } = await startLogin(prefix);
  const res = await retry429(() => request('GET', callbackPath(prefix, email, state), undefined, stateCookie));
  const sid = /sid=[0-9a-f]{64}/.exec(res.setCookie || '');
  assert.ok(res.status === 302 && sid, 'login of ' + email + ': ' + res.status + ' ' + res.location);
  return sid[0];
}

function percentile(values, p) {
  if (values.length === 0) {
    return null;
  }
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.max(0, Math.ceil((p / 100) * sorted.length) - 1)];
}
const r1 = (v) => (v === null ? null : Math.round(v * 10) / 10);
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function content(vu, n) {
  const head = `vu=${vu} write=${n} `;
  return head + 'x'.repeat(DOC_BYTES - head.length);
}

async function metrics(replica) {
  const res = await request('GET', `/_replica/${replica}/metrics`);
  assert.equal(res.status, 200, `metrics of ${replica}`);
  return res.json;
}

async function dockerStats() {
  try {
    const { stdout } = await run(
      'docker',
      ['stats', '--no-stream', '--format', '{{.Name}} cpu={{.CPUPerc}} mem={{.MemUsage}}'],
      { env, timeout: 30000 }
    );
    const lines = stdout.trim().split('\n').filter((l) => l.startsWith(PROJECT + '-'));
    return lines;
  } catch (err) {
    return ['docker stats failed: ' + err.message.split('\n')[0]];
  }
}

// One run at a given number of VUs (= writes per second). Returns the raw measurements.
async function runLoad(vus) {
  const replicas = ['app1', 'app2'];
  const users = [];
  for (let i = 0; i < vus; i++) {
    const replica = replicas[i % 2];
    // Phase 2: each VU is its own user, registered during setup (not measured). The nginx auth rate
    // limit answers 429 to a fast registration burst; that is waited out here.
    // Phase 2e: the first WorkOS login (through the fake) creates the user.
    const cookie = await workosLogin(`/_replica/${replica}`, `load-${vus}-${i}-${process.pid}-${Date.now()}@test.example`);
    const created = await request('POST', `/_replica/${replica}/api/docs`, { title: `load-${vus}-${i}` }, cookie);
    assert.equal(created.status, 201, 'creating the document of VU ' + i);
    users.push({ i, replica, cookie, id: created.json.id, version: created.json.version, writes: 0, inFlight: false });
  }

  // Requests are recorded with their send time (ms since t0) and completion order.
  const records = [];
  const lags = [];
  let skipped = 0;
  const t0 = performance.now();
  const measureStart = WARMUP_MS;
  const measureEnd = WARMUP_MS + MEASURE_MS;
  let stopped = false;
  const pending = new Set();

  function track(p) {
    pending.add(p);
    p.finally(() => pending.delete(p));
  }

  function schedule(fn, atMs) {
    const delay = Math.max(0, t0 + atMs - performance.now());
    setTimeout(() => {
      lags.push(performance.now() - (t0 + atMs));
      fn();
    }, delay);
  }

  function writeTick(u, k) {
    if (stopped) {
      return;
    }
    // Next write at a fixed time (no drift); VU offsets are spread evenly over one second.
    schedule(() => writeTick(u, k + 1), (k + 1) * 1000 + (u.i / vus) * 1000);
    if (u.inFlight) {
      skipped++; // previous PUT still unanswered: do not send a stale version
      return;
    }
    u.inFlight = true;
    const sentAt = performance.now() - t0;
    u.writes++;
    track(
      request('PUT', `/_replica/${u.replica}/api/docs/${u.id}`, { content: content(u.i, u.writes), version: u.version }, u.cookie).then((res) => {
        u.inFlight = false;
        if (res.status === 200) {
          u.version = res.json.version;
        }
        records.push({ kind: 'PUT', replica: u.replica, sentAt, ms: res.ms, status: res.status, error: res.error });
      })
    );
  }

  function readTick(u, k) {
    if (stopped) {
      return;
    }
    schedule(() => readTick(u, k + 1), (k + 1) * GET_EVERY_MS + (u.i / vus) * GET_EVERY_MS);
    const sentAt = performance.now() - t0;
    track(
      request('GET', `/_replica/${u.replica}/api/docs/${u.id}`, undefined, u.cookie).then((res) => {
        records.push({ kind: 'GET', replica: u.replica, sentAt, ms: res.ms, status: res.status, error: res.error });
      })
    );
  }

  for (const u of users) {
    schedule(() => writeTick(u, 0), (u.i / vus) * 1000);
    schedule(() => readTick(u, 0), (u.i / vus) * GET_EVERY_MS);
  }

  let stats = [];
  schedule(async () => {
    stats = await dockerStats();
  }, WARMUP_MS + MEASURE_MS / 2);

  await sleep(measureEnd + 50);
  stopped = true;
  while (pending.size > 0) {
    await Promise.all([...pending]);
  }

  // Server side: read /metrics now, while the window still holds the end of the run
  // (nothing else is sending; /metrics requests are not counted by the server).
  const server = {};
  for (const r of replicas) {
    server[r] = await metrics(r);
  }

  return { vus, users, records, lags, skipped, measureStart, measureEnd, server, stats };
}

function analyse(result) {
  const { records, measureStart, measureEnd, lags, skipped, server, vus } = result;
  const inWindow = records.filter((r) => r.sentAt >= measureStart && r.sentAt < measureEnd);
  const writes = inWindow.filter((r) => r.kind === 'PUT');
  const reads = inWindow.filter((r) => r.kind === 'GET');
  const ok = (r) => r.status >= 200 && r.status < 300;
  const lat = (rs) => rs.filter(ok).map((r) => r.ms);

  const statusCounts = {};
  for (const r of records) {
    const key = r.status === 0 ? 'error:' + r.error : String(r.status);
    statusCounts[key] = (statusCounts[key] || 0) + 1;
  }
  const failed = records.filter((r) => !ok(r));
  const conflicts = records.filter((r) => r.status === 409).length;
  const fiveXX = records.filter((r) => r.status >= 500).length;
  const networkErrors = records.filter((r) => r.status === 0).length;

  const first10 = writes.filter((r) => r.sentAt < measureStart + 10000);
  const last10 = writes.filter((r) => r.sentAt >= measureEnd - 10000);

  // Per replica: the last METRICS_WINDOW requests completed by the client (all kinds, same as /metrics).
  // Completion order is the order the records were pushed.
  const perReplica = {};
  for (const name of ['app1', 'app2']) {
    const all = records.filter((r) => r.replica === name);
    const lastN = all.slice(-METRICS_WINDOW);
    const clientP95 = percentile(lastN.map((r) => r.ms), 95);
    const serverP95 = server[name].latencyMs.p95;
    perReplica[name] = {
      clientP95Last1000: r1(clientP95),
      metricsP95: serverP95,
      diffMs: serverP95 === null ? null : r1(clientP95 - serverP95),
      metricsSampleSize: server[name].latencyMs.sampleSize,
      clientSampleSize: lastN.length
    };
  }

  const writeP95 = percentile(lat(writes), 95);
  const readP95 = percentile(lat(reads), 95);
  return {
    targetWritesPerSecond: vus,
    achievedWritesPerSecond: r1(writes.length / (MEASURE_MS / 1000)),
    skippedWritesBecausePreviousInFlight: skipped,
    measuredWrites: writes.length,
    measuredReads: reads.length,
    writeLatencyMs: { p50: r1(percentile(lat(writes), 50)), p95: r1(writeP95), p99: r1(percentile(lat(writes), 99)), max: r1(Math.max(...lat(writes))) },
    readLatencyMs: { p50: r1(percentile(lat(reads), 50)), p95: r1(readP95), p99: r1(percentile(lat(reads), 99)), max: r1(Math.max(...lat(reads))) },
    writeP95First10sMs: r1(percentile(lat(first10), 95)),
    writeP95Last10sMs: r1(percentile(lat(last10), 95)),
    statusCounts,
    failedRequests: failed.length,
    nonSuccessResponses: failed.filter((r) => r.status !== 0).length,
    http409: conflicts,
    http5xx: fiveXX,
    networkErrorsOrTimeouts: networkErrors,
    clientTimerLagMs: { p95: r1(percentile(lags, 95)), p99: r1(percentile(lags, 99)), max: r1(Math.max(...lags)) },
    clientTimingTrustworthy: percentile(lags, 95) <= LAG_LIMIT_MS,
    perReplica,
    stackStatsMidRun: result.stats
  };
}

function printReport(report) {
  console.log(
    `\n===== AC5 load report: ${report.targetWritesPerSecond} writes/s target =====\n` +
      `Duration ${MEASURE_MS / 1000} s measured (+${WARMUP_MS / 1000} s warm-up excluded). Mix per VU: 1 PUT/s on its own ${DOC_BYTES / 1024} KB document + 1 GET every ${GET_EVERY_MS / 1000} s.\n` +
      'Load generator runs on the SAME machine as the stack: conservative, NOT a production figure.\n' +
      'VUs go through /_replica/app1 and /_replica/app2 (half each): nginx balancing is bypassed and NOT tested here.\n' +
      JSON.stringify(report, null, 2) +
      '\n'
  );
}

test.before(async () => {
  assert.equal(env.COMPOSE_PROJECT_NAME, 'collabdocs-load');
  await compose(['down', '-v', '--remove-orphans']);
  await compose(['up', '-d', '--build', '--wait'], { timeout: 600000 });
});

test.after(async () => {
  agent.destroy();
  await compose(['down', '-v', '--remove-orphans']).catch((err) => console.error(err.message));
  fs.rmSync(backupDir, { recursive: true, force: true });
});

test('NFR1 (P2-E2): login callback p95 < 200 ms at 6 logins/s (MVP burst), through nginx', { timeout: 6 * 60 * 1000 }, async () => {
  const emails = [];
  for (let i = 0; i < LOGIN_USERS; i++) {
    const email = `login-${i}-${process.pid}-${Date.now()}@test.example`;
    await workosLogin('', email); // the first login creates the account
    emails.push(email);
  }
  const total = LOGINS_PER_SECOND * (MEASURE_MS / 1000);
  // One state per measured login, made before the run at about 9/s (under the nginx limit of 10/s).
  const states = [];
  for (let k = 0; k < total; k++) {
    states.push(await startLogin(''));
    await sleep(110);
  }
  await sleep(6000); // let the nginx auth limit (burst 50, 10/s) refill

  const records = [];
  const lags = [];
  const t0 = performance.now();
  const pending = [];
  for (let k = 0; k < total; k++) {
    const at = (k * 1000) / LOGINS_PER_SECOND;
    pending.push(
      new Promise((resolve) => {
        setTimeout(async () => {
          lags.push(performance.now() - (t0 + at));
          const { state, stateCookie } = states[k];
          const res = await request('GET', callbackPath('', emails[k % emails.length], state), undefined, stateCookie);
          records.push(res);
          resolve();
        }, Math.max(0, t0 + at - performance.now()));
      })
    );
  }
  await Promise.all(pending);

  const statusCounts = {};
  for (const r of records) {
    const made = r.status === 302 && r.location === '/' && /sid=[0-9a-f]{64}/.test(r.setCookie || '');
    const key = r.status === 0 ? 'error:' + r.error : made ? 'session' : String(r.status) + ' ' + r.location;
    statusCounts[key] = (statusCounts[key] || 0) + 1;
  }
  const ok = records.filter((r) => r.status === 302 && r.location === '/').map((r) => r.ms);
  const report = {
    loginsPerSecond: LOGINS_PER_SECOND,
    logins: records.length,
    users: LOGIN_USERS,
    statusCounts,
    loginLatencyMs: { p50: r1(percentile(ok, 50)), p95: r1(percentile(ok, 95)), p99: r1(percentile(ok, 99)), max: r1(Math.max(...ok)) },
    clientTimerLagMs: { p95: r1(percentile(lags, 95)), max: r1(Math.max(...lags)) }
  };
  console.log('\n===== NFR1 login report =====\nLoad generator on the SAME machine as the stack: conservative, NOT a production figure.\n' + JSON.stringify(report, null, 2) + '\n');
  assert.deepEqual(Object.keys(statusCounts), ['session'], 'every login made a session (no 429, no 5xx, no error redirect)');
  assert.ok(report.loginLatencyMs.p95 < LOGIN_P95_LIMIT_MS, `login p95 ${report.loginLatencyMs.p95} ms must be < ${LOGIN_P95_LIMIT_MS} ms`);
});

test('AC5: 100 writes/s (the exercise), thresholds asserted', { timeout: 5 * 60 * 1000 }, async () => {
  const report = analyse(await runLoad(100));
  printReport(report);
  assert.equal(report.http5xx, 0, `5xx responses: ${report.http5xx}, must be 0`);
  assert.equal(report.failedRequests, 0, `failed requests (network errors, timeouts, any non-2xx): ${report.failedRequests}, must be 0`);
  assert.ok(report.writeLatencyMs.p95 < P95_LIMIT_MS, `write p95 ${report.writeLatencyMs.p95} ms must be < ${P95_LIMIT_MS} ms`);
  assert.ok(report.readLatencyMs.p95 < P95_LIMIT_MS, `read p95 ${report.readLatencyMs.p95} ms must be < ${P95_LIMIT_MS} ms`);
  assert.ok(
    report.writeP95Last10sMs < RATIO_LIMIT * report.writeP95First10sMs,
    `write p95 last 10 s (${report.writeP95Last10sMs} ms) must be < ${RATIO_LIMIT} x first 10 s (${report.writeP95First10sMs} ms) = ${RATIO_LIMIT * report.writeP95First10sMs} ms`
  );
});

test('400 writes/s (design target): REPORT-ONLY, the target is not enforced', { timeout: 5 * 60 * 1000 }, async () => {
  const report = analyse(await runLoad(400));
  printReport(report);
  assert.equal(report.failedRequests, 0, 'the run completed with no failed requests');
});
