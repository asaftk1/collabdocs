// Starts createApp(deps) with the in-memory implementations on 127.0.0.1 inside the test process
// (P3-D4: nothing outside the process is reached). Shared by the unit handler and middleware tests.
const path = require('node:path');
const crypto = require('node:crypto');
const { createApp } = require('../../src/app');
const { createLog } = require('../../src/log');
const { createMemoryStorage, createFakeClock } = require('./memory-storage');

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

// A recording stand-in for the Socket.IO server the routes still use until 3c.
function recordingIo() {
  const emitted = [];
  const disconnected = [];
  const io = {
    to: (room) => ({ emit: (event, payload) => emitted.push({ room, event, payload }) }),
    in: (room) => ({ disconnectSockets: () => disconnected.push(room) })
  };
  return { io, emitted, disconnected };
}

async function startApp() {
  const clock = createFakeClock();
  const storage = createMemoryStorage({ clock });
  const lines = [];
  const metrics = recordingMetrics();
  const log = createLog({ instance: 'unit', countError: metrics.countError, write: (l) => lines.push(JSON.parse(l)) });
  const realtime = recordingIo();
  const app = createApp({
    config: {
      instance: 'unit',
      staticDir: path.join(__dirname, '..', '..', 'public'),
      secureCookie: false,
      publicOrigin: 'http://localhost:3000',
      workos: { apiUrl: 'http://127.0.0.1:9', apiKey: 'sk_test_unit', clientId: 'client_unit' }
    },
    log,
    metrics,
    storage,
    documents: storage.documents,
    sessions: storage.sessions,
    users: storage.users,
    io: () => realtime.io,
    clock
  });
  const server = await new Promise((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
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
    emitted: realtime.emitted,
    disconnected: realtime.disconnected,
    close: () => new Promise((r) => server.close(r))
  };
}

module.exports = { startApp, sha256 };
