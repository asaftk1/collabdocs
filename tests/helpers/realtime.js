// Phase 2b: raw Socket.IO clients for the real-time tests (C9). A browser sends the session cookie
// and its Origin by itself; these helpers set both headers explicitly.
const { io } = require('socket.io-client');
const { entry } = require('./http');

const sockets = new Set();
const defaultOrigin = new URL(entry).origin;

// base: the entry point or a replica path (e.g. http://localhost:3180/_replica/app1).
// Resolves { socket, error }: error is the connect_error (with error.data.code) when rejected.
function connect(base, cookie, { origin = defaultOrigin, timeoutMs = 5000 } = {}) {
  const target = new URL(base.replace(/\/$/, '') + '/');
  const headers = {};
  if (origin) headers.origin = origin;
  if (cookie) headers.cookie = cookie;
  const socket = io(target.origin, {
    path: target.pathname + 'socket.io/',
    transports: ['websocket'],
    extraHeaders: headers,
    forceNew: true,
    reconnection: false
  });
  sockets.add(socket);
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve({ socket, error: new Error('connect timeout') }), timeoutMs);
    socket.once('connect', () => {
      clearTimeout(timer);
      resolve({ socket, error: null });
    });
    socket.once('connect_error', (error) => {
      clearTimeout(timer);
      resolve({ socket, error });
    });
  });
}

// Connects and fails the test when the handshake is rejected.
async function connected(base, cookie, options) {
  const { socket, error } = await connect(base, cookie, options);
  if (error) {
    throw new Error('handshake rejected: ' + error.message + ' ' + JSON.stringify(error.data));
  }
  return socket;
}

function join(socket, docId, timeoutMs = 5000) {
  return socket.timeout(timeoutMs).emitWithAck('join', { docId });
}

// Records every event of the given names with its arrival time (ms, performance.now()).
function record(socket, names = ['update', 'saved']) {
  const log = [];
  for (const name of names) {
    socket.on(name, (msg) => log.push({ name, msg, at: performance.now() }));
  }
  return log;
}

function closeAll() {
  for (const s of sockets) s.disconnect();
  sockets.clear();
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function until(check, timeoutMs = 5000, stepMs = 10) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    if (await check()) return true;
    await sleep(stepMs);
  }
  return false;
}

function p95(values) {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.ceil(0.95 * sorted.length) - 1];
}

module.exports = { connect, connected, join, record, closeAll, sleep, until, p95 };
