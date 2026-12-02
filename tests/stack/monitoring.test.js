// Phase 2c, AC7 (FR4, NFR3): errors are visible through monitoring.
// - promtool unit tests of the alert rules (monitoring/rules.test.yml), run with the Prometheus image.
// - /metrics/prometheus: reachable on the internal network only, with the C10 metric names and
//   route-template labels; nginx answers 404 for it on every path.
// - Integration: Postgres is stopped while a client keeps using a session created BEFORE the stop, so
//   the auth-first order answers 503 (not 401). HighErrorRate must fire within 5 minutes of the stop,
//   with the production rule settings, and be listed by Alertmanager; 503 counts by route are queryable.
// - Stopping a replica fires ReplicaDown for that replica.
// - Grafana is up with the provisioned dashboard.
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { compose, run, up, sleep, baseUrl, projectDir } = require('../helpers/compose');
const { rawCall, register } = require('../helpers/http');

// Monitoring APIs are queried from inside the containers (their host ports are random on test stacks).
async function internalGet(service, url) {
  const { stdout } = await compose(['exec', '-T', service, 'wget', '-qO-', url]);
  return stdout;
}

const promQuery = async (expr) =>
  JSON.parse(await internalGet('prometheus', 'http://127.0.0.1:9090/api/v1/query?query=' + encodeURIComponent(expr))).data.result;

async function firing(alertname) {
  const { data } = JSON.parse(await internalGet('prometheus', 'http://127.0.0.1:9090/api/v1/alerts'));
  return data.alerts.filter((a) => a.labels.alertname === alertname && a.state === 'firing');
}

async function alertmanagerHas(alertname) {
  const alerts = JSON.parse(await internalGet('alertmanager', 'http://127.0.0.1:9093/api/v2/alerts?active=true'));
  return alerts.filter((a) => a.labels.alertname === alertname);
}

async function poll(check, timeoutMs, intervalMs = 5000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    const result = await check();
    if (result) {
      return result;
    }
    await sleep(intervalMs);
  }
  return null;
}

// An earlier stack test (failover, health) may have left an alert firing; a test that starts while its
// alert still fires would pass without proving anything.
async function untilClear(alertname) {
  const clear = await poll(async () => (await firing(alertname)).length === 0, 180000, 5000);
  assert.ok(clear, alertname + ' is not firing before the test starts');
}

test.after(async () => {
  // Restore whatever a failed test left stopped.
  await compose(['start', 'db', 'app1', 'app2']).catch(() => {});
});

test('promtool: the alert rules pass their unit tests (fires at 1.1%, not at 0.9%; for 1 m; ReplicaDown; fan-out; collab persist)', async () => {
  const dir = path.join(projectDir, 'monitoring');
  const { stdout } = await run('docker', ['run', '--rm', '-v', dir + ':/w:ro', '-w', '/w', '--entrypoint', 'promtool', 'prom/prometheus:v3.1.0', 'test', 'rules', 'rules.test.yml']);
  assert.match(stdout, /SUCCESS/);
});

test('/metrics/prometheus: internal only, C10 metrics with route templates; both replicas scraped', async () => {
  await up();
  for (const p of ['/metrics/prometheus', '/METRICS/prometheus', '/metrics/prometheus/', '/_replica/app1/metrics/prometheus', '/_replica/app2/metrics/prometheus']) {
    const res = await fetch(baseUrl + p);
    assert.equal(res.status, 404, 'nginx does not expose ' + p);
  }
  const user = await register(baseUrl);
  const doc = (await rawCall(baseUrl, 'POST', '/api/docs', { body: { title: 'metrics' }, cookie: user.cookie })).body;
  await rawCall(baseUrl + '/_replica/app1', 'GET', '/api/docs/' + doc.id, { cookie: user.cookie });
  const text = await internalGet('prometheus', 'http://app1:3000/metrics/prometheus');
  for (const name of ['http_requests_total', 'http_request_duration_seconds_bucket', 'app_errors_total', 'ws_connections', 'auth_logins_total', 'auth_login_duration_seconds_bucket', 'realtime_pubsub_errors_total']) {
    assert.match(text, new RegExp('^' + name, 'm'), name);
  }
  assert.match(text, /http_requests_total\{method="GET",route="\/api\/docs\/:id",status="200"\} \d+/, 'route template, not the document id');
  assert.ok(!text.includes(doc.id), 'no document id in any label');
  // The deployed config (with its rule file at the container path) is valid.
  const { stdout: checked } = await compose(['exec', '-T', 'prometheus', 'promtool', 'check', 'config', '/etc/prometheus/prometheus.yml']);
  assert.match(checked, /SUCCESS: 4 rules found/);
  const targets = await poll(async () => {
    const up1 = await promQuery('up{job="app"} == 1');
    return up1.length === 2 ? up1 : null;
  }, 60000);
  assert.ok(targets, 'Prometheus scrapes app1 and app2');
});

test('AC7: Postgres stopped with an existing session: 503s, HighErrorRate fires within 5 minutes and reaches Alertmanager; 503s by route are queryable', async () => {
  await up();
  await untilClear('HighErrorRate');
  const user = await register(baseUrl); // the session exists before the stop
  const statuses = [];
  let stopTraffic = false;
  let stoppedAt;
  try {
    await compose(['stop', 'db']);
    stoppedAt = Date.now();
    const traffic = (async () => {
      while (!stopTraffic) {
        const res = await rawCall(baseUrl, 'GET', '/api/docs', { cookie: user.cookie }).catch(() => ({ status: 0 }));
        statuses.push(res.status);
        await sleep(200);
      }
    })();
    const alert = await poll(async () => (await firing('HighErrorRate'))[0], 5 * 60 * 1000);
    const elapsed = (Date.now() - stoppedAt) / 1000;
    console.log('HighErrorRate firing ' + elapsed.toFixed(0) + ' s after Postgres stopped (' + statuses.length + ' requests)');
    assert.ok(alert, 'HighErrorRate fired within 5 minutes (NFR3)');
    assert.equal(alert.labels.severity, 'page');
    const inAlertmanager = await poll(async () => (await alertmanagerHas('HighErrorRate'))[0], 60000, 2000);
    assert.ok(inAlertmanager, 'Alertmanager lists HighErrorRate');
    stopTraffic = true;
    await traffic;
    const counts = statuses.reduce((m, s) => ({ ...m, [s]: (m[s] || 0) + 1 }), {});
    console.log('statuses during the outage: ' + JSON.stringify(counts));
    assert.deepEqual(Object.keys(counts), ['503'], 'every request with the pre-stop session got 503 (never 401)');
    const byRoute = await promQuery('sum by (route, status) (http_requests_total{job="app",status="503"})');
    assert.ok(byRoute.some((r) => r.metric.route === '/api/docs' && Number(r.value[1]) > 0), '503s by route and status are queryable');
  } finally {
    stopTraffic = true;
    await up();
  }
});

test('stopping a replica fires ReplicaDown for that replica and reaches Alertmanager', async () => {
  await up();
  await untilClear('ReplicaDown');
  try {
    await compose(['stop', 'app2']);
    const t0 = Date.now();
    const alert = await poll(async () => (await firing('ReplicaDown')).find((a) => a.labels.instance === 'app2:3000'), 120000, 3000);
    console.log('ReplicaDown firing ' + ((Date.now() - t0) / 1000).toFixed(0) + ' s after app2 stopped');
    assert.ok(alert, 'ReplicaDown fired for app2');
    assert.deepEqual((await firing('ReplicaDown')).map((a) => a.labels.instance), ['app2:3000'], 'only app2 is down');
    assert.ok(await poll(async () => (await alertmanagerHas('ReplicaDown'))[0], 60000, 2000), 'Alertmanager lists ReplicaDown');
  } finally {
    await up();
  }
});

test('Grafana: healthy, anonymous read-only access, the CollabDocs dashboard is provisioned', async () => {
  await up();
  const health = JSON.parse(await internalGet('grafana', 'http://127.0.0.1:3000/api/health'));
  assert.equal(health.database, 'ok');
  const found = JSON.parse(await internalGet('grafana', 'http://127.0.0.1:3000/api/search?query=CollabDocs'));
  assert.ok(found.some((d) => d.uid === 'collabdocs'), 'dashboard provisioned');
  const dash = JSON.parse(await internalGet('grafana', 'http://127.0.0.1:3000/api/dashboards/uid/collabdocs'));
  assert.equal(dash.meta.canSave, false, 'read-only for the anonymous viewer');
  const exprs = JSON.stringify(dash.dashboard.panels);
  for (const metric of ['http_requests_total', 'http_request_duration_seconds_bucket', 'up{', 'auth_login_duration_seconds_bucket', 'realtime_pubsub_errors_total', 'ws_connections']) {
    assert.ok(exprs.includes(metric), 'a panel uses ' + metric);
  }
});
