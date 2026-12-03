// NFR3 and D1: losing one app replica must not be visible to clients.
// Each test starts from a freshly created stack, so the tests are independent of each other.
const test = require('node:test');
const assert = require('node:assert/strict');
const { compose, freshStack, inspect, sleep, waitFor, status, baseUrl } = require('../helpers/compose');
const { api } = require('../helpers/http');
const { io } = require('socket.io-client');
const { connected, join, record, closeAll, until } = require('../helpers/realtime');
const { openClient } = require('../helpers/collab-client');
const Y = require('yjs');

test.after(closeAll);

const client = api(baseUrl);
// A replica is up when its /healthz answers 200 (the process runs and the database answers).
const replicaUp = (name) => async () => (await status(baseUrl + '/_replica/' + name + '/healthz')) === 200;

// Phase 2: document reads need the session cookie of `client` (one user for this file).
const signedIn = async () => ({ headers: { cookie: await client.cookie() } });

// Background GET traffic through nginx. Always call stop(), also when an assertion fails.
function startTraffic(path) {
  const stats = { total: 0, failed: 0, maxMs: 0, codes: {} };
  let running = true;
  const loop = (async () => {
    while (running) {
      const t = Date.now();
      const code = await status(baseUrl + path, await signedIn());
      stats.total++;
      stats.codes[code] = (stats.codes[code] || 0) + 1;
      if (code !== 200) {
        stats.failed++;
      }
      stats.maxMs = Math.max(stats.maxMs, Date.now() - t);
      await sleep(40);
    }
  })();
  return {
    async stop() {
      running = false;
      await loop;
      return stats;
    }
  };
}

async function setup() {
  await freshStack();
  const doc = (await client.post('/api/docs', { title: 'failover' })).body;
  assert.equal(await replicaUp('app1')(), true, 'app1 is up');
  assert.equal(await replicaUp('app2')(), true, 'app2 is up');
  return doc;
}

async function nginxTail() {
  return (await compose(['logs', '--no-color', '--tail', '15', 'nginx'])).stdout;
}

test('crashed replica (node process killed inside the container): no client errors, Docker restarts it', async () => {
  const doc = await setup();
  const traffic = startTraffic('/api/docs/' + doc.id);
  try {
    await sleep(500);
    const before = Number(await inspect('app1', '{{.RestartCount}}'));
    const t0 = Date.now();
    // Real crash: kill -9 the node process; the init process exits non-zero and so does the container.
    // The exec session dies with the container, so a non-zero exit of this command is expected.
    await compose(['exec', '-T', 'app1', 'sh', '-c', 'kill -9 $(pidof node)']).catch(() => {});
    const downSeen = await waitFor(async () => !(await replicaUp('app1')()), 5000, 50);
    const back = await waitFor(replicaUp('app1'), 60000);
    const seconds = back === null ? null : (Date.now() - t0) / 1000;
    const after = Number(await inspect('app1', '{{.RestartCount}}'));
    await sleep(1500);
    const stats = await traffic.stop();
    console.log('crash: replica serving again after ' + seconds + ' s; restart count ' + before + ' -> ' + after +
      '; outage visible on replica path: ' + (downSeen !== null) + '; traffic ' + JSON.stringify(stats));
    assert.notEqual(back, null, 'replica came back within 60 s');
    assert.ok(seconds < 60);
    assert.equal(after, before + 1, 'the restart was done by Docker\'s restart policy');
    assert.ok(stats.total > 20, 'traffic actually ran');
    assert.equal(stats.failed, 0, 'no client-visible failures: ' + JSON.stringify(stats.codes));
  } finally {
    await traffic.stop();
  }
});

test('a replica killed or stopped manually is NOT restarted by Docker (documented behavior)', async () => {
  const doc = await setup();
  const traffic = startTraffic('/api/docs/' + doc.id);
  try {
    await compose(['kill', 'app1']);
    await sleep(12000);
    assert.equal(await inspect('app1', '{{.State.Status}}'), 'exited', 'still down after 12 s');
    assert.equal(await replicaUp('app1')(), false);
    const stats = await traffic.stop();
    assert.equal(stats.failed, 0, 'service stayed available on the other replica: ' + JSON.stringify(stats.codes));
  } finally {
    await traffic.stop();
  }
});

test('stopped replica: service continues, writes work, replica returns after start', async () => {
  const doc = await setup();
  const traffic = startTraffic('/api/docs/' + doc.id);
  try {
    await compose(['stop', 'app1']);
    assert.notEqual(await waitFor(async () => !(await replicaUp('app1')()), 5000, 50), null, 'app1 is really down');
    // Writes through the shared entry point keep working while one replica is down.
    let version = doc.version;
    for (let i = 0; i < 10; i++) {
      const res = await client.put('/api/docs/' + doc.id, { content: 'during outage ' + i, version });
      assert.equal(res.status, 200, 'write ' + i + ' during outage: ' + JSON.stringify(res.body) + '\n' + (await nginxTail()));
      version = res.body.version;
    }
    const t0 = Date.now();
    await compose(['start', 'app1']);
    const back = await waitFor(replicaUp('app1'), 60000);
    console.log('stop/start: replica serving again ' + (Date.now() - t0) / 1000 + ' s after start');
    assert.notEqual(back, null, 'replica serves again after start');
    await sleep(1500);
    const stats = await traffic.stop();
    assert.equal(stats.failed, 0, 'no client-visible failures: ' + JSON.stringify(stats.codes));
  } finally {
    await traffic.stop();
  }
});

test('hung replica (paused): the first requests wait for the proxy timeout, then succeed on the other replica', async () => {
  const doc = await setup(); // fresh nginx: no failure state, so the first timeout is really exercised
  await compose(['pause', 'app1']);
  try {
    const latencies = [];
    const codes = [];
    for (let i = 0; i < 6; i++) {
      const t = Date.now();
      codes.push(await status(baseUrl + '/api/docs/' + doc.id, await signedIn()));
      latencies.push(Date.now() - t);
    }
    console.log('hung, first requests: codes ' + JSON.stringify(codes) + ' latencies ' + JSON.stringify(latencies));
    assert.ok(codes.every((c) => c === 200), 'every request succeeded: ' + JSON.stringify(codes));
    const slow = latencies.filter((ms) => ms >= 4500);
    assert.ok(slow.length >= 1, 'the first-timeout case was exercised (a request waited for the 5 s read timeout)');
    assert.ok(Math.max(...latencies) < 6500, 'no request waited longer than the proxy read timeout plus margin');
    assert.ok(latencies.filter((ms) => ms < 500).length >= 1, 'once the replica is marked failed, requests are fast again');
    // After the 10 s failure window, nginx probes the hung replica once more.
    await sleep(11000);
    const t = Date.now();
    assert.equal(await status(baseUrl + '/api/docs/' + doc.id, await signedIn()), 200);
    console.log('hung, re-probe request took ' + (Date.now() - t) + ' ms');
    assert.ok(Date.now() - t < 6500);
  } finally {
    await compose(['unpause', 'app1']);
  }
  assert.notEqual(await waitFor(replicaUp('app1'), 30000), null, 'replica serves again after unpause');
});

test('real-time: a socket on a crashed replica reconnects through nginx and receives updates again', async () => {
  const doc = await setup();
  const cookie = await client.cookie();
  // Place the socket on app1: app2 is stopped while it connects through nginx.
  await compose(['stop', 'app2']);
  const socket = io(baseUrl, {
    transports: ['websocket'],
    extraHeaders: { cookie, origin: baseUrl },
    reconnectionDelay: 200,
    reconnectionDelayMax: 1000,
    forceNew: true
  });
  const joins = [];
  // Like doc.html: join the document room on every (re)connect.
  socket.on('connect', () => socket.emit('join', { docId: doc.id }, (ack) => joins.push(ack)));
  const received = record(socket, ['update']);
  try {
    assert.ok(await until(() => joins.length === 1, 10000), 'joined on app1');
    await compose(['start', 'app2']);
    assert.notEqual(await waitFor(replicaUp('app2'), 60000), null, 'app2 is back');
    const peer = await openClient(baseUrl + '/_replica/app2', cookie, doc.id);
    assert.deepEqual(peer.joined, { ok: true });

    const t0 = Date.now();
    await compose(['exec', '-T', 'app1', 'sh', '-c', 'kill -9 $(pidof node)']).catch(() => {});
    assert.ok(await until(() => joins.length === 2, 20000), 'reconnected and joined again: ' + JSON.stringify(joins));
    console.log('real-time reconnect after a replica crash: ' + (Date.now() - t0) + ' ms');
    assert.deepEqual(joins, [{ ok: true }, { ok: true }]);
    // like doc.html after a reconnect: sync, so the replica that now serves the socket has the document open
    const synced = await socket.timeout(5000).emitWithAck('sync', { docId: doc.id, sv: Y.encodeStateVector(new Y.Doc()) });
    assert.equal(synced.ok, true);
    peer.type('after failover');
    assert.ok(await until(() => received.length >= 1, 5000), 'updates arrive again');
    const seen = new Y.Doc();
    Y.applyUpdate(seen, new Uint8Array(synced.update));
    for (const e of received) Y.applyUpdate(seen, new Uint8Array(e.msg.update));
    assert.equal(seen.getText('t').toString(), 'after failover');
  } finally {
    socket.close();
  }
  assert.notEqual(await waitFor(replicaUp('app1'), 60000), null, 'app1 restarted by Docker');
});
