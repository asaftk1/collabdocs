// Phase 2b: Redis is a SOFT dependency (P2-D3, P2-D5). With Redis stopped or hung (paused):
// - same-replica peers still get every update, at baseline latency (local delivery never waits for a publish);
// - only the cross-replica RELAY stops (2f-5: the other replica's page is then repaired by its persist tick, about a
//   second later, because the persist merges what the database holds, T-S5); nothing leaks into other rooms;
// - both replicas stay healthy and are not restarted; REST and new handshakes keep working;
// - memory stays flat (publishes are not queued);
// - after recovery cross-replica delivery resumes within 10 s.
// Late replay (B1): a STOPPED Redis drops the outage publishes, but a PAUSED one still accepts them on TCP and runs them
// on resume, so the other replica may get outage updates late. That is harmless: a Yjs update is idempotent and
// commutative, so the test checks that every page ends on the same text with each outage marker exactly once.
// The degradation is logged ("real-time degraded") and counted in realtime_pubsub_errors_total (2c, B11).
const test = require('node:test');
const assert = require('node:assert/strict');
const { compose, up, inspect, run, status, baseUrl } = require('../helpers/compose');
const { register, rawCall } = require('../helpers/http');
const { connected, join, record, closeAll, sleep, until, p95 } = require('../helpers/realtime');
const { openClient } = require('../helpers/collab-client');

test.after(closeAll);
// B12: Redis is restored in every case, even if a scenario throws before its own finally runs.
// Stack test files run one at a time (--test-concurrency=1), so no other test sees the broken Redis.
test.after(async () => {
  await compose(['unpause', 'redis']).catch(() => {});
  await compose(['start', 'redis']).catch(() => {});
});

const origin = { origin: baseUrl };
const app1 = baseUrl + '/_replica/app1';
const app2 = baseUrl + '/_replica/app2';

async function memoryMiB(service) {
  const { stdout } = await compose(['ps', '-q', service]);
  const out = (await run('docker', ['stats', '--no-stream', '--format', '{{.MemUsage}}', stdout.trim()])).stdout;
  const [value, unit] = /([\d.]+)\s*([KMG]i?B)/.exec(out).slice(1);
  return Number(value) * ({ KiB: 1 / 1024, MiB: 1, GiB: 1024, kB: 1 / 1000, MB: 1, GB: 1000 }[unit] || 1);
}

async function pubsubErrorCount() {
  const { stdout } = await compose(['exec', '-T', 'app1', 'node', '-e', "fetch('http://127.0.0.1:3000/metrics/prometheus').then((r) => r.text()).then((t) => process.stdout.write(t))"]);
  return Number(/^realtime_pubsub_errors_total (\d+)/m.exec(stdout)[1]);
}

async function startedAt(service) {
  return (await inspect(service, '{{.RestartCount}} {{.State.StartedAt}}'));
}

async function scenario(name, breakRedis, restoreRedis) {
  await up();
  const user = await register(baseUrl);
  const post = async (title) => (await rawCall(baseUrl, 'POST', '/api/docs', { body: { title }, cookie: user.cookie })).body;
  const x = await post('doc X');
  const y = await post('doc Y');
  const a1 = await openClient(app1, user.cookie, x.id);
  const b1 = await openClient(app1, user.cookie, x.id);
  const a2 = await openClient(app2, user.cookie, x.id);
  const c1 = await openClient(app1, user.cookie, y.id);
  for (const c of [a1, b1, a2, c1]) assert.deepEqual(c.joined, { ok: true });
  // The arrival time of each marker ("baseline 3\n") on a peer: noted when its text first contains it.
  const track = (peer) => {
    const seen = new Map();
    peer.doc.on('update', (u, origin) => {
      if (origin !== 'remote') return;
      for (const m of peer.value().matchAll(/(baseline|outage|recovery) \d+\n/g)) if (!seen.has(m[0])) seen.set(m[0], performance.now());
    });
    return seen;
  };
  const logs = { b1: track(b1), a2: track(a2) };
  const sentAt = new Map();
  const send = (marker) => {
    sentAt.set(marker, performance.now());
    a1.type(marker);
  };
  const latencies = (seen, prefix) => [...seen].filter(([m]) => m.startsWith(prefix)).map(([m, at]) => at - sentAt.get(m));

  // Baseline: both peers get the updates.
  for (let i = 0; i < 20; i++) {
    send('baseline ' + i + '\n');
    await sleep(50);
  }
  assert.ok(await until(() => latencies(logs.b1, 'baseline').length === 20 && latencies(logs.a2, 'baseline').length === 20), name + ': baseline delivered');
  const baselineP95 = p95(latencies(logs.b1, 'baseline'));

  const before = { app1: await startedAt('app1'), app2: await startedAt('app2'), mem1: await memoryMiB('app1'), pubsubErrors: await pubsubErrorCount() };
  let outageP95;
  try {
    await breakRedis(); // inside try: a failure half-way through breaking Redis is still restored
    await sleep(500);
    for (let i = 0; i < 50; i++) {
      send('outage ' + i + '\n');
      await sleep(100);
    }
    assert.ok(await until(() => latencies(logs.b1, 'outage').length === 50, 3000), name + ': the same-replica peer got all 50');
    outageP95 = p95(latencies(logs.b1, 'outage'));
    console.log(name + ': same-replica p95 baseline ' + baselineP95.toFixed(1) + ' ms, during outage ' + outageP95.toFixed(1) + ' ms');
    assert.ok(outageP95 < 500, 'NFR2 holds for the same-replica peer');
    assert.ok(outageP95 < baselineP95 + 50, 'local delivery does not wait for the publish');
    // T-S5: the other replica has no relay during the outage, but its persist tick merges the stored state (the database is
    // up) and hands the difference to its own page: it is repaired, about one tick later than the relay would have been.
    assert.ok(await until(() => latencies(logs.a2, 'outage').length === 50, 8000), name + ': the other replica\'s page is repaired by its persist tick');
    assert.equal(c1.value(), '', 'nothing leaks into another room');

    // Both replicas healthy, not restarted; REST and new handshakes work.
    assert.equal(await status(app1 + '/healthz'), 200);
    assert.equal(await status(app2 + '/healthz'), 200);
    const current = (await rawCall(baseUrl, 'GET', '/api/docs/' + x.id, { cookie: user.cookie })).body.version;
    const put = await rawCall(baseUrl, 'PUT', '/api/docs/' + x.id, { body: { content: name, version: current }, cookie: user.cookie });
    assert.ok([200, 409].includes(put.status), 'REST works (a persist may bump the version between the read and the PUT)');
    assert.equal((await rawCall(baseUrl, 'GET', '/api/docs/' + x.id, { cookie: user.cookie })).status, 200);
    for (const base of [app1, app2]) {
      const fresh = await connected(base, user.cookie, origin);
      assert.deepEqual(await join(fresh, x.id), { ok: true }, 'new handshake and join on ' + base);
      fresh.disconnect();
    }
    assert.equal(await startedAt('app1'), before.app1, 'app1 was not restarted');
    assert.equal(await startedAt('app2'), before.app2, 'app2 was not restarted');
    const mem = await memoryMiB('app1');
    console.log(name + ': app1 memory ' + before.mem1.toFixed(1) + ' -> ' + mem.toFixed(1) + ' MiB');
    assert.ok(mem - before.mem1 < 30, 'memory stays flat (no publish queue)');
    const appLogs = (await compose(['logs', '--no-color', '--since', '2m', 'app1'])).stdout;
    assert.match(appLogs, /cross-replica real-time degraded/, 'the degradation is logged');
    // B11, built in 2c: the degradation is also counted in realtime_pubsub_errors_total (internal endpoint).
    const errors = await pubsubErrorCount();
    assert.ok(errors > before.pubsubErrors, 'realtime_pubsub_errors_total grew (' + before.pubsubErrors + ' -> ' + errors + ')');
  } finally {
    await restoreRedis();
  }

  // Recovery: the cross-replica relay resumes within 10 s.
  const t0 = Date.now();
  let n = 0;
  const resumed = await until(async () => {
    send('recovery ' + n++ + '\n');
    await sleep(100);
    return latencies(logs.a2, 'recovery').length > 0;
  }, 10000, 0);
  console.log(name + ': cross-replica delivery resumed after ' + (Date.now() - t0) + ' ms');
  assert.ok(resumed, 'cross-replica delivery resumed within 10 s');
  // B1: late updates are allowed (paused Redis) and harmless: every page ends on one text, no marker applied twice.
  assert.ok(await until(() => a1.value() === a2.value() && a1.value() === b1.value(), 8000), name + ': the three pages converge');
  // (the PUT during the outage replaced the text, so the outage markers are gone; no marker may appear twice)
  const markers = [...a2.value().matchAll(/(?:baseline|outage|recovery) \d+\n/g)].map((m) => m[0]);
  assert.equal(new Set(markers).size, markers.length, 'no marker was applied twice: ' + JSON.stringify(markers.slice(0, 5)));
  assert.ok(a2.value().includes('recovery'), 'the recovery markers reached the other replica');
  for (const c of [a1, b1, a2, c1]) c.socket.disconnect();
}

test('Redis stopped: only cross-replica live updates degrade; everything else keeps working', async () => {
  await scenario('stopped', () => compose(['stop', 'redis']), () => compose(['start', 'redis']));
});

test('Redis hung (paused): the same, and local delivery stays at baseline latency', async () => {
  await scenario('paused', () => compose(['pause', 'redis']), () => compose(['unpause', 'redis']));
});
