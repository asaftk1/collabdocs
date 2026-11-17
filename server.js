// Composition root (P3-D5): reads the configuration once, checks it, builds the dependencies, calls
// createApp(deps), attaches real-time, listens, and owns the shutdown order.
//
// Storage is built by src/adapters/postgres.js (3b).
// TEMPORARY (3a-3b): Socket.IO, Redis and prom-client are still used here directly. They move into
// src/adapters/ in 3c (real-time, Redis fan-out) and 3d (metrics, identity provider).
const http = require('http');
const path = require('path');
const { Server } = require('socket.io');
const { createAdapter } = require('@socket.io/redis-adapter');
const { createClient } = require('redis');
const promClient = require('prom-client');
const { createApp } = require('./src/app');
const { createLog } = require('./src/log');
const { createPostgresStorage } = require('./src/adapters/postgres');
const { storageCause } = require('./src/errors');
const { readToken, sha256 } = require('./src/http/middleware/session');
const { uuidPattern } = require('./src/http/routes/docs');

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

// ----- 4. createApp(deps) -----
let io = null;
const app = createApp({
  config,
  log,
  metrics,
  storage,
  documents: storage.documents,
  sessions: storage.sessions,
  users: storage.users,
  io: () => io
});

// ----- 5. Real-time, attached to the HTTP server -----
// TEMPORARY (3a; moves to src/adapters/socketio.js and src/realtime/handlers.js in 3c).
// Phase 2b real-time channel (P2-D3, P2-D3b, P2-D3c, C9): Socket.IO, websocket transport only (no
// long-polling, so nginx needs no sticky sessions). One room per document ("doc:<id>") and one per session
// ("session:<token hash>", for logout). The server only relays edits; persistence stays the REST PUT.
const server = http.createServer(app);
io = new Server(server, { transports: ['websocket'], pingInterval: 25000, pingTimeout: 20000 });
metrics.connectionSource(() => io.of('/').sockets.size);
const hashPattern = /^[0-9a-f]{64}$/;

function rejection(code) {
  const err = new Error(code === 'unavailable' ? 'Storage unavailable' : 'Authentication required');
  err.data = { code };
  return err;
}

// The Origin must be this site (blocks cross-site WebSocket hijacking). nginx passes the browser's
// Host header unchanged on the socket paths, so Origin host and Host must be equal.
function sameOrigin(origin, host) {
  try {
    return Boolean(origin) && new URL(origin).host === host;
  } catch (err) {
    return false;
  }
}

// Handshake, in the REST status order (P2-D2b): bad Origin, no or malformed cookie -> "unauthorized"
// without the database; lookup fails -> "unavailable"; no valid session -> "unauthorized".
io.use(async (socket, next) => {
  const req = socket.request;
  const token = readToken(req);
  if (!token || !sameOrigin(req.headers.origin, req.headers.host)) {
    return next(rejection('unauthorized'));
  }
  const tokenHash = sha256(token);
  let session;
  try {
    session = await storage.sessions.findLive(tokenHash);
  } catch (err) {
    log.error('storage error', storageCause(err), 'storage');
    return next(rejection('unavailable'));
  }
  if (!session) {
    return next(rejection('unauthorized'));
  }
  socket.data.userId = session.userId;
  socket.data.tokenHash = tokenHash;
  next();
});

io.on('connection', (socket) => {
  socket.join('session:' + socket.data.tokenHash);

  // join { docId } -> ack { ok: true } | { error: "not_found" } | { error: "unavailable" }.
  // Ownership and the session are checked again here (AC4): another user's document is "not_found".
  // Two repository calls (P3-B): the session is still live, then the document with the owner condition.
  socket.on('join', async (msg, ack) => {
    if (typeof ack !== 'function') {
      return;
    }
    const docId = msg && msg.docId;
    if (typeof docId !== 'string' || !uuidPattern.test(docId)) {
      return ack({ error: 'not_found' });
    }
    try {
      const session = await storage.sessions.findLive(socket.data.tokenHash);
      if (!session) {
        return ack({ error: 'not_found' });
      }
      const doc = await storage.documents.findOne({ id: docId, ownerId: session.userId });
      if (!doc) {
        return ack({ error: 'not_found' });
      }
    } catch (err) {
      log.error('storage error', storageCause(err), 'storage');
      return ack({ error: 'unavailable' });
    }
    socket.join('doc:' + docId);
    ack({ ok: true });
  });

  // edit { docId, base, from, to, text }: relayed to the other members of the room, only from a
  // socket that joined it. No database access, so relaying keeps working during a database outage.
  socket.on('edit', (msg) => {
    if (!msg || typeof msg.docId !== 'string' || !socket.rooms.has('doc:' + msg.docId)) {
      return;
    }
    const { docId, base, from, to, text } = msg;
    if (typeof base !== 'string' || !hashPattern.test(base) || !Number.isInteger(from) || !Number.isInteger(to) ||
        from < 0 || to < from || typeof text !== 'string') {
      return;
    }
    socket.to('doc:' + docId).emit('edit', { docId, base, from, to, text });
  });
});

// Session sweep (B2): logout disconnects sockets through Redis, and the handshake checks the session only
// once, so a socket can outlive its session (logout while Redis is down, expiry while connected). Every
// SESSION_SWEEP_MS (default 60 s) each replica checks the sessions of its own sockets with ONE query and
// disconnects the sockets whose session is gone or expired. If the query fails, nobody is disconnected
// (a database outage must not end live editing, P2-D3c).
async function sweepSessions() {
  const sockets = [...io.of('/').sockets.values()];
  if (sockets.length === 0) {
    return;
  }
  const hashes = [...new Set(sockets.map((s) => s.data.tokenHash))];
  let live;
  try {
    live = await storage.sessions.liveTokenHashes(hashes);
  } catch (err) {
    log.error('session sweep skipped', storageCause(err), 'storage');
    return;
  }
  let closed = 0;
  for (const socket of sockets) {
    if (!live.has(socket.data.tokenHash)) {
      socket.disconnect(true);
      closed++;
    }
  }
  if (closed > 0) {
    log('info', { msg: 'session sweep', disconnected: closed });
  }
}

setInterval(sweepSessions, config.sweepMs).unref();

// Cross-replica fan-out through Redis pub/sub, as a SOFT dependency (P2-D3): the app starts and serves
// without Redis, local delivery never waits for a publish, and publishes are not queued while Redis is
// down (they fail at once and are counted). Without REDIS_URL (local development) there is no fan-out.
let lastRedisLog = 0;

function setupRedis(url) {
  const reconnectStrategy = (retries) => Math.min(100 * 2 ** retries, 5000) + Math.floor(Math.random() * 250);
  // Publisher: no offline queue, so publishes fail at once while Redis is unreachable; a bounded command
  // queue, so a hung Redis (paused: TCP still accepts data, no replies) cannot grow memory without limit.
  const pub = createClient({
    url,
    disableOfflineQueue: true,
    commandsQueueMaxLength: 1000,
    socket: { reconnectStrategy, connectTimeout: 2000 }
  });
  // Subscriber: keeps its few SUBSCRIBE commands queued until Redis is reachable; it never publishes.
  const sub = createClient({ url, socket: { reconnectStrategy, connectTimeout: 2000 } });
  for (const [role, client] of [['pub', pub], ['sub', sub]]) {
    client.on('error', (err) => {
      metrics.countPubsubError();
      if (Date.now() - lastRedisLog > 10000) {
        lastRedisLog = Date.now();
        log.error('redis ' + role + ' error (cross-replica real-time degraded)', err);
      }
    });
    client.on('ready', () => log('info', { msg: 'redis ' + role + ' ready' }));
  }
  // The adapter does not wait for (or catch) its publishes; a rejected publish is counted here
  // instead of becoming an unhandled rejection that would end the process.
  const rawPublish = pub.publish.bind(pub);
  pub.publish = (channel, message) =>
    rawPublish(channel, message).catch(() => {
      metrics.countPubsubError();
    });
  // The adapter does not catch its SUBSCRIBE promises either; a failed one (Redis lost between the
  // command and its reply) is counted and retried, instead of ending the process.
  for (const method of ['subscribe', 'pSubscribe']) {
    const raw = sub[method].bind(sub);
    const call = (...args) =>
      raw(...args).catch(() => {
        metrics.countPubsubError();
        setTimeout(() => call(...args), 1000).unref();
      });
    sub[method] = call;
  }
  pub.connect().catch(() => {});
  sub.connect().catch(() => {});
  // Watchdog: a hung Redis produces no error event, so it is detected by a PING that gets no answer.
  setInterval(async () => {
    if (!pub.isReady) {
      return;
    }
    let timer;
    const timeout = new Promise((_resolve, reject) => {
      timer = setTimeout(() => reject(new Error('no answer to PING within 2 s')), 2000);
    });
    try {
      await Promise.race([pub.ping(), timeout]);
    } catch (err) {
      pub.emit('error', err);
    } finally {
      clearTimeout(timer);
    }
  }, 2000).unref();
  io.adapter(createAdapter(pub, sub));
  return { pub, sub };
}

const redis = config.redisUrl ? setupRedis(config.redisUrl) : null;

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

// ----- 7. Shutdown order: real-time first (io.close() also closes the HTTP server), then storage, then exit -----
process.on('SIGTERM', () => {
  log('info', { msg: 'shutting down' });
  io.close(() => {
    storage.close().then(() => process.exit(0), () => process.exit(1));
  });
});
