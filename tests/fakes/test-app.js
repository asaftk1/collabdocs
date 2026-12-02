// Starts createApp(deps) with the in-memory implementations on 127.0.0.1 inside the test process
// (P3-D4: nothing outside the process is reached). Shared by the unit handler and middleware tests.
// Phase 5 (P5-D5 W1): builds the application and the AuthService and passes them in createApp(deps), as
// server.js does. The fake clock start and the user emails stay as they are (the golden tests use them).
const path = require('node:path');
const crypto = require('node:crypto');
const { createApp } = require('../../src/web/app');
const { createLog } = require('../../src/infrastructure/log');
const { createMemoryStorage, createFakeClock } = require('./memory-storage');
const { createMemoryRealtime } = require('./memory-realtime');
const { createMemoryIdentity } = require('./memory-identity');
const { createRealtimeHandlers } = require('../../src/web/realtime/handlers');
const { createApplication } = require('../../src/application');
const { createYjsEngine } = require('../../src/infrastructure/adapters/yjs');
const { createAuthService } = require('../../src/infrastructure/auth-service');

const sha256 = (text) => crypto.createHash('sha256').update(text).digest('hex');

function recordingMetrics() {
  const calls = [];
  const rec = (name) => (...args) => calls.push([name, ...args]);
  return {
    calls,
    errorKinds: () => calls.filter((c) => c[0] === 'countError').map((c) => c[1]),
    recordHttp: rec('recordHttp'),
    recordLogin: rec('recordLogin'),
    recordWorkosCall: rec('recordWorkosCall'),
    countError: rec('countError'),
    countPubsubError: rec('countPubsubError'),
    connectionSource: rec('connectionSource'),
    render: async () => ({ contentType: 'text/plain', body: '' })
  };
}

async function startApp({ identityWaitMs, identityRealWaitMs } = {}) {
  const clock = createFakeClock();
  const storage = createMemoryStorage({ clock });
  const lines = [];
  const metrics = recordingMetrics();
  const log = createLog({ instance: 'unit', countError: metrics.countError, write: (l) => lines.push(JSON.parse(l)) });
  const realtime = createMemoryRealtime();
  const identity = createMemoryIdentity({
    ...(identityWaitMs === undefined ? {} : { waitMs: identityWaitMs }),
    ...(identityRealWaitMs === undefined ? {} : { realWaitMs: identityRealWaitMs })
  });
  const publicOrigin = 'http://localhost:3000';
  const application = createApplication({
    documents: storage.documents,
    revisions: storage.revisions,
    users: storage.users,
    sessions: storage.sessions,
    realtime,
    collab: createYjsEngine(),
    now: () => new Date(clock.now()),
    log
  });
  const auth = createAuthService({ storage, users: storage.users, sessions: storage.sessions, identity, realtime, publicOrigin });
  const app = createApp({
    config: {
      instance: 'unit',
      staticDir: path.join(__dirname, '..', '..', 'public'),
      secureCookie: false,
      publicOrigin
    },
    log,
    metrics,
    storage,
    sessions: storage.sessions,
    application,
    auth,
    clock
  });
  const server = await new Promise((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  const realtimeHandlers = createRealtimeHandlers({ sessions: storage.sessions, application, log, realtime });
  realtime.attach(server, realtimeHandlers);
  const base = 'http://127.0.0.1:' + server.address().port;

  const call = async (method, urlPath, { headers = {}, body } = {}) => {
    const res = await fetch(base + urlPath, { method, headers, body, redirect: 'manual' });
    const text = await res.text();
    // The access line is written on 'finish'; give it a tick before reading the log.
    await new Promise((r) => setImmediate(r));
    let json = null;
    try {
      json = JSON.parse(text);
    } catch (err) {
      // not JSON
    }
    return { status: res.status, headers: res.headers, text, json };
  };

  // A user with a live session; returns { userId, cookie, token }.
  let n = 0;
  async function login({ maxAgeSeconds = 3600 } = {}) {
    n++;
    const userId = crypto.randomUUID();
    await storage.users.createIfAbsent({ id: userId, email: `user${n}@example.test`, workosUserId: `user_${n}` });
    const token = crypto.randomBytes(32).toString('hex');
    await storage.sessions.create({ tokenHash: sha256(token), userId, maxAgeSeconds, workosSessionId: null });
    return { userId, token, cookie: 'sid=' + token };
  }

  return {
    call,
    login,
    storage,
    clock,
    lines,
    metrics,
    realtime,
    realtimeHandlers,
    identity,
    emitted: realtime.broadcasts,
    disconnected: realtime.disconnectedSessions,
    close: () => new Promise((r) => server.close(r))
  };
}

module.exports = { startApp, sha256 };
