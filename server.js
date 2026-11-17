// Composition root (P3-D5): reads the configuration once, checks it, builds the dependencies, calls
// createApp(deps), attaches real-time, listens, and owns the shutdown order.
//
// Storage is built by src/adapters/postgres.js (3b); real-time by src/adapters/socketio.js with the Redis
// fan-out of src/adapters/redis-fanout.js, and its rules live in src/realtime/handlers.js (3c).
// TEMPORARY (3a-3c): prom-client is still used here directly; it moves into src/adapters/ in 3d.
const http = require('http');
const path = require('path');
const promClient = require('prom-client');
const { createApp } = require('./src/app');
const { createLog } = require('./src/log');
const { createPostgresStorage } = require('./src/adapters/postgres');
const { createSocketIoGateway } = require('./src/adapters/socketio');
const { setupRedis } = require('./src/adapters/redis-fanout');
const { createRealtimeHandlers } = require('./src/realtime/handlers');

// ----- 1. Configuration, read from the environment once -----
const config = {
  port: process.env.PORT || 3000,
  instance: process.env.INSTANCE_NAME || 'local',
  databaseUrl: process.env.DATABASE_URL,
  redisUrl: process.env.REDIS_URL || null,
  // Only the cookie flag needs TLS; the stack serves plain HTTP (TLS is a recorded known gap).
  secureCookie: process.env.COOKIE_SECURE === '1',
  sweepMs: Number(process.env.SESSION_SWEEP_MS) || 60000,
  staticDir: path.join(__dirname, 'public'),
  // Phase 2e (P2-E1, P2-S10): WorkOS AuthKit proves identity; our own opaque session is created on the callback.
  workos: {
    apiUrl: (process.env.WORKOS_API_URL || 'https://api.workos.com').replace(/\/+$/, ''),
    apiKey: process.env.WORKOS_API_KEY || '',
    clientId: process.env.WORKOS_CLIENT_ID || ''
  },
  // L4: the addresses WorkOS sends the browser back to come from configuration, never from the Host header.
  publicOrigin: (process.env.PUBLIC_ORIGIN || 'http://localhost:3000').replace(/\/+$/, '')
};
// The provider label of the login metric is kept for the dashboard.
const authProvider = 'workos';

function configError() {
  if (!config.workos.apiKey || !config.workos.clientId) {
    return 'WORKOS_API_KEY and WORKOS_CLIENT_ID are required';
  }
  try {
    if (new URL(config.publicOrigin).origin !== config.publicOrigin) throw new Error();
  } catch (err) {
    return 'PUBLIC_ORIGIN must be an origin such as http://localhost:3000';
  }
  return null;
}

// ----- 2. Check it, and exit 1 before listening -----
const startupError = configError();
if (startupError) {
  createLog({ instance: config.instance })('error', { msg: 'invalid configuration: ' + startupError });
  process.exit(1);
}

// ----- 3. Build the dependencies -----

// TEMPORARY (3a; moves to src/adapters/prometheus.js in 3d): Prometheus metrics (P2-D4, contract C10),
// behind the approved metrics API. Names, labels and buckets are unchanged.
function createMetrics() {
  const registry = new promClient.Registry();
  promClient.collectDefaultMetrics({ register: registry });
  const httpRequests = new promClient.Counter({
    name: 'http_requests_total',
    help: 'HTTP requests by method, route template and status code',
    labelNames: ['method', 'route', 'status'],
    registers: [registry]
  });
  const httpDuration = new promClient.Histogram({
    name: 'http_request_duration_seconds',
    help: 'HTTP request duration by method and route template',
    labelNames: ['method', 'route'],
    buckets: [0.005, 0.01, 0.025, 0.05, 0.1, 0.2, 0.5, 1, 2.5, 5],
    registers: [registry]
  });
  const appErrors = new promClient.Counter({
    name: 'app_errors_total',
    help: 'Errors logged by the app, by kind (storage, unhandled)',
    labelNames: ['kind'],
    registers: [registry]
  });
  const logins = new promClient.Counter({
    name: 'auth_logins_total',
    help: 'Login attempts by result (success, invalid, rejected, error) and provider (workos)',
    labelNames: ['result', 'provider'],
    registers: [registry]
  });
  // NFR1 as redefined in P2-E2: for WorkOS logins this is our callback time WITHOUT the WorkOS call.
  const loginDuration = new promClient.Histogram({
    name: 'auth_login_duration_seconds',
    help: 'Login duration on our server, excluding WorkOS calls (NFR1: p95 < 200 ms)',
    buckets: [0.005, 0.01, 0.025, 0.05, 0.075, 0.1, 0.15, 0.2, 0.3, 0.5, 1],
    registers: [registry]
  });
  // P2-E2: the excluded part stays visible.
  const workosDuration = new promClient.Histogram({
    name: 'workos_request_duration_seconds',
    help: 'Duration of calls to the WorkOS API, by call and outcome',
    labelNames: ['call', 'outcome'],
    buckets: [0.05, 0.1, 0.2, 0.3, 0.5, 1, 2, 5],
    registers: [registry]
  });
  const pubsubErrors = new promClient.Counter({
    name: 'realtime_pubsub_errors_total',
    help: 'Redis pub/sub errors: cross-replica real-time delivery degraded (P2-D3)',
    registers: [registry]
  });
  let connections = () => 0;
  new promClient.Gauge({
    name: 'ws_connections',
    help: 'Open real-time sockets on this replica',
    registers: [registry],
    collect() {
      this.set(connections());
    }
  });
  for (const kind of ['storage', 'unhandled']) appErrors.inc({ kind }, 0);
  for (const result of ['success', 'invalid', 'rejected', 'error']) logins.inc({ result, provider: authProvider }, 0);
  pubsubErrors.inc(0);

  return {
    recordHttp({ method, route, status, seconds }) {
      httpRequests.inc({ method, route, status: String(status) });
      httpDuration.observe({ method, route }, seconds);
    },
    recordLogin(result, seconds) {
      logins.inc({ result, provider: authProvider });
      loginDuration.observe(seconds);
    },
    recordWorkosCall(call, outcome, seconds) {
      workosDuration.observe({ call, outcome }, seconds);
    },
    countError(kind) {
      appErrors.inc({ kind });
    },
    countPubsubError() {
      pubsubErrors.inc();
    },
    connectionSource(fn) {
      connections = fn;
    },
    async render() {
      return { contentType: registry.contentType, body: await registry.metrics() };
    }
  };
}

const metrics = createMetrics();
const log = createLog({ instance: config.instance, countError: (kind) => metrics.countError(kind) });

const storage = createPostgresStorage({
  connectionString: config.databaseUrl,
  onIdleError: (err) => log.error('idle database client error', err, 'storage')
});

// Real-time: the Redis fan-out (only with REDIS_URL), the gateway, and the handlers with the rules.
const redis = config.redisUrl ? setupRedis(config.redisUrl, { log, metrics }) : null;
const realtime = createSocketIoGateway({ fanout: redis });
const realtimeHandlers = createRealtimeHandlers({ sessions: storage.sessions, documents: storage.documents, log });
metrics.connectionSource(() => realtime.connectionCount());

// ----- 4. createApp(deps) -----
const app = createApp({
  config,
  log,
  metrics,
  storage,
  documents: storage.documents,
  sessions: storage.sessions,
  users: storage.users,
  realtime
});

// ----- 5. Real-time, attached to the HTTP server -----
const server = http.createServer(app);
realtime.attach(server, realtimeHandlers);
setInterval(() => realtimeHandlers.sweep(realtime), config.sweepMs).unref();

// ----- 6. Listen -----
server.listen(config.port, () => {
  log('info', {
    msg: 'CollabDocs running',
    port: Number(config.port),
    realtimeFanout: redis ? 'redis' : 'local only',
    authProvider,
    publicOrigin: config.publicOrigin
  });
});

// ----- 7. Shutdown order: real-time first (it also closes the HTTP server), then storage, then exit -----
process.on('SIGTERM', () => {
  log('info', { msg: 'shutting down' });
  realtime.close().then(() => {
    storage.close().then(() => process.exit(0), () => process.exit(1));
  });
});
