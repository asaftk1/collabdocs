// Composition root (P3-D5): reads the configuration once, checks it, builds the dependencies, calls
// createApp(deps), attaches real-time, listens, and owns the shutdown order.
//
// Storage is built by src/infrastructure/adapters/postgres.js (3b); real-time by src/infrastructure/adapters/socketio.js with the Redis
// fan-out of src/infrastructure/adapters/redis-fanout.js, and its rules live in src/web/realtime/handlers.js (3c).
// Metrics are built by src/infrastructure/adapters/prometheus.js and the identity provider by src/infrastructure/adapters/workos.js (3d).
const http = require('http');
const path = require('path');
const { createApp } = require('./src/web/app');
const { createLog } = require('./src/infrastructure/log');
const { createAuthService } = require('./src/infrastructure/auth-service');
const { createApplication } = require('./src/application');
const { createMetrics } = require('./src/infrastructure/adapters/prometheus');
const { createWorkosProvider } = require('./src/infrastructure/adapters/workos');
const { createPostgresStorage } = require('./src/infrastructure/adapters/postgres');
const { createSocketIoGateway } = require('./src/infrastructure/adapters/socketio');
const { setupRedis } = require('./src/infrastructure/adapters/redis-fanout');
const { createRealtimeHandlers } = require('./src/web/realtime/handlers');
const { createYjsEngine, assertCollabEngine } = require('./src/infrastructure/adapters/yjs');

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

const metrics = createMetrics({ authProvider });
const log = createLog({ instance: config.instance, countError: (kind) => metrics.countError(kind) });

const storage = createPostgresStorage({
  connectionString: config.databaseUrl,
  onIdleError: (err) => log.error('idle database client error', err, 'storage')
});

// Real-time: the Redis fan-out (only with REDIS_URL), the gateway, and the handlers with the rules.
const redis = config.redisUrl ? setupRedis(config.redisUrl, { log, metrics }) : null;
const realtime = createSocketIoGateway({ fanout: redis });
const identity = createWorkosProvider({ ...config.workos, metrics });
metrics.connectionSource(() => realtime.connectionCount());
metrics.poolWaitingSource(() => storage.poolWaiting());

// The collaborative-editing engine (P2-F1, 2f-4). `collab` is a required dependency of the application layer, which does
// not check it (D5): this is the one check, before the server listens.
const collab = createYjsEngine();
try {
  assertCollabEngine(collab);
} catch (err) {
  log.error('invalid wiring: ' + err.message, err, 'unhandled');
  process.exit(1);
}
metrics.collabOpenSource({ count: () => collab.openCount(), bytes: () => collab.openBytes() });

// The application layer (P5-D5 W1): the use cases and the dispatcher, built once; and the AuthService.
const application = createApplication({
  documents: storage.documents,
  revisions: storage.revisions,
  users: storage.users,
  sessions: storage.sessions,
  realtime,
  collab,
  now: () => new Date(),
  log
});
const auth = createAuthService({
  storage, users: storage.users, sessions: storage.sessions, identity, realtime, publicOrigin: config.publicOrigin
});

// Real-time handlers (P5-D5 amendment D1a): the handshake and the session sweep, plus U14 and U15.
const realtimeHandlers = createRealtimeHandlers({ sessions: storage.sessions, application, log, realtime, metrics });

// ----- 4. createApp(deps) -----
const app = createApp({
  config,
  log,
  metrics,
  storage,
  sessions: storage.sessions,
  application,
  auth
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
// 2f-4 (AC-F18): every dirty collaborative document is persisted once (within a deadline) before the sockets close.
process.on('SIGTERM', () => {
  log('info', { msg: 'shutting down' });
  realtimeHandlers.flushCollab().then((stillDirty) => {
    if (stillDirty > 0) log.error('shutdown with unpersisted collaborative documents: ' + stillDirty, new Error('flush deadline'), 'storage');
  }, (err) => log.error('collab flush failed', err, 'storage')).then(() => {
    realtimeHandlers.collab.stop();
    return realtime.close();
  }).then(() => {
    storage.close().then(() => process.exit(0), () => process.exit(1));
  });
});
