// The metrics module (src/infrastructure/adapters/prometheus.js) keeps every metric of ours byte-identical to Phase 2
// (P2-D4, contract C10; dashboards and alert rules depend on them): names, help texts, types, labels,
// buckets and the zero-initialised series. The expected text below was rendered from the Phase 3c code
// (createMetrics in server.js at d6794c8, unchanged since Phase 2 apart from the API wrapper), before it
// moved. prom-client's own default metrics (process_*, nodejs_*) are not ours and are not compared.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createMetrics } = require('../../src/infrastructure/adapters/prometheus');

const ours = ['http_requests_total', 'http_request_duration_seconds', 'app_errors_total', 'auth_logins_total',
  'auth_login_duration_seconds', 'workos_request_duration_seconds', 'realtime_pubsub_errors_total', 'ws_connections'];
const keep = (text) =>
  text.split('\n').filter((l) => ours.some((n) => l.startsWith(n) || l.startsWith('# HELP ' + n + ' ') || l.startsWith('# TYPE ' + n + ' '))).join('\n');

const expectedFresh = [
  "# HELP http_requests_total HTTP requests by method, route template and status code",
  "# TYPE http_requests_total counter",
  "# HELP http_request_duration_seconds HTTP request duration by method and route template",
  "# TYPE http_request_duration_seconds histogram",
  "# HELP app_errors_total Errors logged by the app, by kind (storage, unhandled)",
  "# TYPE app_errors_total counter",
  "app_errors_total{kind=\"storage\"} 0",
  "app_errors_total{kind=\"unhandled\"} 0",
  "# HELP auth_logins_total Login attempts by result (success, invalid, rejected, error) and provider (workos)",
  "# TYPE auth_logins_total counter",
  "auth_logins_total{result=\"success\",provider=\"workos\"} 0",
  "auth_logins_total{result=\"invalid\",provider=\"workos\"} 0",
  "auth_logins_total{result=\"rejected\",provider=\"workos\"} 0",
  "auth_logins_total{result=\"error\",provider=\"workos\"} 0",
  "# HELP auth_login_duration_seconds Login duration on our server, excluding WorkOS calls (NFR1: p95 < 200 ms)",
  "# TYPE auth_login_duration_seconds histogram",
  "auth_login_duration_seconds_bucket{le=\"0.005\"} 0",
  "auth_login_duration_seconds_bucket{le=\"0.01\"} 0",
  "auth_login_duration_seconds_bucket{le=\"0.025\"} 0",
  "auth_login_duration_seconds_bucket{le=\"0.05\"} 0",
  "auth_login_duration_seconds_bucket{le=\"0.075\"} 0",
  "auth_login_duration_seconds_bucket{le=\"0.1\"} 0",
  "auth_login_duration_seconds_bucket{le=\"0.15\"} 0",
  "auth_login_duration_seconds_bucket{le=\"0.2\"} 0",
  "auth_login_duration_seconds_bucket{le=\"0.3\"} 0",
  "auth_login_duration_seconds_bucket{le=\"0.5\"} 0",
  "auth_login_duration_seconds_bucket{le=\"1\"} 0",
  "auth_login_duration_seconds_bucket{le=\"+Inf\"} 0",
  "auth_login_duration_seconds_sum 0",
  "auth_login_duration_seconds_count 0",
  "# HELP workos_request_duration_seconds Duration of calls to the WorkOS API, by call and outcome",
  "# TYPE workos_request_duration_seconds histogram",
  "# HELP realtime_pubsub_errors_total Redis pub/sub errors: cross-replica real-time delivery degraded (P2-D3)",
  "# TYPE realtime_pubsub_errors_total counter",
  "realtime_pubsub_errors_total 0",
  "# HELP ws_connections Open real-time sockets on this replica",
  "# TYPE ws_connections gauge",
  "ws_connections 0"
].join('\n');

const expectedAfterCalls = [
  "# HELP http_requests_total HTTP requests by method, route template and status code",
  "# TYPE http_requests_total counter",
  "http_requests_total{method=\"GET\",route=\"/api/docs/:id\",status=\"200\"} 1",
  "http_requests_total{method=\"PUT\",route=\"/api/docs/:id\",status=\"409\"} 1",
  "# HELP http_request_duration_seconds HTTP request duration by method and route template",
  "# TYPE http_request_duration_seconds histogram",
  "http_request_duration_seconds_bucket{le=\"0.005\",method=\"GET\",route=\"/api/docs/:id\"} 0",
  "http_request_duration_seconds_bucket{le=\"0.01\",method=\"GET\",route=\"/api/docs/:id\"} 0",
  "http_request_duration_seconds_bucket{le=\"0.025\",method=\"GET\",route=\"/api/docs/:id\"} 1",
  "http_request_duration_seconds_bucket{le=\"0.05\",method=\"GET\",route=\"/api/docs/:id\"} 1",
  "http_request_duration_seconds_bucket{le=\"0.1\",method=\"GET\",route=\"/api/docs/:id\"} 1",
  "http_request_duration_seconds_bucket{le=\"0.2\",method=\"GET\",route=\"/api/docs/:id\"} 1",
  "http_request_duration_seconds_bucket{le=\"0.5\",method=\"GET\",route=\"/api/docs/:id\"} 1",
  "http_request_duration_seconds_bucket{le=\"1\",method=\"GET\",route=\"/api/docs/:id\"} 1",
  "http_request_duration_seconds_bucket{le=\"2.5\",method=\"GET\",route=\"/api/docs/:id\"} 1",
  "http_request_duration_seconds_bucket{le=\"5\",method=\"GET\",route=\"/api/docs/:id\"} 1",
  "http_request_duration_seconds_bucket{le=\"+Inf\",method=\"GET\",route=\"/api/docs/:id\"} 1",
  "http_request_duration_seconds_sum{method=\"GET\",route=\"/api/docs/:id\"} 0.012",
  "http_request_duration_seconds_count{method=\"GET\",route=\"/api/docs/:id\"} 1",
  "http_request_duration_seconds_bucket{le=\"0.005\",method=\"PUT\",route=\"/api/docs/:id\"} 0",
  "http_request_duration_seconds_bucket{le=\"0.01\",method=\"PUT\",route=\"/api/docs/:id\"} 0",
  "http_request_duration_seconds_bucket{le=\"0.025\",method=\"PUT\",route=\"/api/docs/:id\"} 0",
  "http_request_duration_seconds_bucket{le=\"0.05\",method=\"PUT\",route=\"/api/docs/:id\"} 0",
  "http_request_duration_seconds_bucket{le=\"0.1\",method=\"PUT\",route=\"/api/docs/:id\"} 0",
  "http_request_duration_seconds_bucket{le=\"0.2\",method=\"PUT\",route=\"/api/docs/:id\"} 0",
  "http_request_duration_seconds_bucket{le=\"0.5\",method=\"PUT\",route=\"/api/docs/:id\"} 1",
  "http_request_duration_seconds_bucket{le=\"1\",method=\"PUT\",route=\"/api/docs/:id\"} 1",
  "http_request_duration_seconds_bucket{le=\"2.5\",method=\"PUT\",route=\"/api/docs/:id\"} 1",
  "http_request_duration_seconds_bucket{le=\"5\",method=\"PUT\",route=\"/api/docs/:id\"} 1",
  "http_request_duration_seconds_bucket{le=\"+Inf\",method=\"PUT\",route=\"/api/docs/:id\"} 1",
  "http_request_duration_seconds_sum{method=\"PUT\",route=\"/api/docs/:id\"} 0.3",
  "http_request_duration_seconds_count{method=\"PUT\",route=\"/api/docs/:id\"} 1",
  "# HELP app_errors_total Errors logged by the app, by kind (storage, unhandled)",
  "# TYPE app_errors_total counter",
  "app_errors_total{kind=\"storage\"} 1",
  "app_errors_total{kind=\"unhandled\"} 0",
  "# HELP auth_logins_total Login attempts by result (success, invalid, rejected, error) and provider (workos)",
  "# TYPE auth_logins_total counter",
  "auth_logins_total{result=\"success\",provider=\"workos\"} 1",
  "auth_logins_total{result=\"invalid\",provider=\"workos\"} 0",
  "auth_logins_total{result=\"rejected\",provider=\"workos\"} 0",
  "auth_logins_total{result=\"error\",provider=\"workos\"} 0",
  "# HELP auth_login_duration_seconds Login duration on our server, excluding WorkOS calls (NFR1: p95 < 200 ms)",
  "# TYPE auth_login_duration_seconds histogram",
  "auth_login_duration_seconds_bucket{le=\"0.005\"} 0",
  "auth_login_duration_seconds_bucket{le=\"0.01\"} 0",
  "auth_login_duration_seconds_bucket{le=\"0.025\"} 1",
  "auth_login_duration_seconds_bucket{le=\"0.05\"} 1",
  "auth_login_duration_seconds_bucket{le=\"0.075\"} 1",
  "auth_login_duration_seconds_bucket{le=\"0.1\"} 1",
  "auth_login_duration_seconds_bucket{le=\"0.15\"} 1",
  "auth_login_duration_seconds_bucket{le=\"0.2\"} 1",
  "auth_login_duration_seconds_bucket{le=\"0.3\"} 1",
  "auth_login_duration_seconds_bucket{le=\"0.5\"} 1",
  "auth_login_duration_seconds_bucket{le=\"1\"} 1",
  "auth_login_duration_seconds_bucket{le=\"+Inf\"} 1",
  "auth_login_duration_seconds_sum 0.021",
  "auth_login_duration_seconds_count 1",
  "# HELP workos_request_duration_seconds Duration of calls to the WorkOS API, by call and outcome",
  "# TYPE workos_request_duration_seconds histogram",
  "workos_request_duration_seconds_bucket{le=\"0.05\",call=\"authenticate\",outcome=\"2xx\"} 0",
  "workos_request_duration_seconds_bucket{le=\"0.1\",call=\"authenticate\",outcome=\"2xx\"} 0",
  "workos_request_duration_seconds_bucket{le=\"0.2\",call=\"authenticate\",outcome=\"2xx\"} 1",
  "workos_request_duration_seconds_bucket{le=\"0.3\",call=\"authenticate\",outcome=\"2xx\"} 1",
  "workos_request_duration_seconds_bucket{le=\"0.5\",call=\"authenticate\",outcome=\"2xx\"} 1",
  "workos_request_duration_seconds_bucket{le=\"1\",call=\"authenticate\",outcome=\"2xx\"} 1",
  "workos_request_duration_seconds_bucket{le=\"2\",call=\"authenticate\",outcome=\"2xx\"} 1",
  "workos_request_duration_seconds_bucket{le=\"5\",call=\"authenticate\",outcome=\"2xx\"} 1",
  "workos_request_duration_seconds_bucket{le=\"+Inf\",call=\"authenticate\",outcome=\"2xx\"} 1",
  "workos_request_duration_seconds_sum{call=\"authenticate\",outcome=\"2xx\"} 0.15",
  "workos_request_duration_seconds_count{call=\"authenticate\",outcome=\"2xx\"} 1",
  "# HELP realtime_pubsub_errors_total Redis pub/sub errors: cross-replica real-time delivery degraded (P2-D3)",
  "# TYPE realtime_pubsub_errors_total counter",
  "realtime_pubsub_errors_total 1",
  "# HELP ws_connections Open real-time sockets on this replica",
  "# TYPE ws_connections gauge",
  "ws_connections 3"
].join('\n');

test('a fresh registry renders our metric families exactly as in Phase 2 (names, help, types, zero series)', async () => {
  const { body, contentType } = await createMetrics({ authProvider: 'workos' }).render();
  assert.equal(keep(body), expectedFresh);
  assert.match(contentType, /^text\/plain; version=0\.0\.4/);
});

test('after the same calls, labels and histogram buckets render exactly as in Phase 2', async () => {
  const m = createMetrics({ authProvider: 'workos' });
  m.connectionSource(() => 3);
  m.recordHttp({ method: 'GET', route: '/api/docs/:id', status: 200, seconds: 0.012 });
  m.recordHttp({ method: 'PUT', route: '/api/docs/:id', status: 409, seconds: 0.3 });
  m.recordLogin('success', 0.021);
  m.recordWorkosCall('authenticate', '2xx', 0.15);
  m.countError('storage');
  m.countPubsubError();
  assert.equal(keep((await m.render()).body), expectedAfterCalls);
});
