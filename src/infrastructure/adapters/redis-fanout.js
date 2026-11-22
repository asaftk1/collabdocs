// Cross-replica fan-out through Redis pub/sub (P2-D3, P3-D1): the only file of the app that imports redis
// and @socket.io/redis-adapter (AC5). No seam of its own: it builds the Socket.IO adapter that
// src/infrastructure/adapters/socketio.js plugs in. setupRedis was moved here from server.js unchanged (3c); the only edits
// are that log and metrics are passed in, the log throttle lives in the function, and the adapter is
// returned instead of being set on the Socket.IO server here.
//
// Redis is a SOFT dependency: the app starts and serves without Redis, local delivery never waits for a
// publish, and publishes are not queued while Redis is down (they fail at once and are counted). Without
// REDIS_URL (local development) there is no fan-out.
const { createAdapter } = require('@socket.io/redis-adapter');
const { createClient } = require('redis');

function setupRedis(url, { log, metrics }) {
  let lastRedisLog = 0;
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
  return { pub, sub, adapter: createAdapter(pub, sub) };
}

module.exports = { setupRedis };
