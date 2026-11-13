// Phase 2b: Redis is a SOFT dependency (P2-D3, P2-D5). With Redis stopped or hung (paused):
// - same-replica peers still get every edit, at baseline latency (local delivery never waits for a publish);
// - only cross-replica delivery stops, and nothing leaks into other rooms;
// - both replicas stay healthy and are not restarted; REST and new handshakes keep working;
// - memory stays flat (publishes are not queued);
// - after recovery cross-replica delivery resumes within 10 s.
// Late replay (B1, accepted): a STOPPED Redis drops the outage publishes, but a PAUSED one still accepts
// them on TCP and runs them on resume, so the other replica may get outage edits late. That is harmless:
// a client applies a delta only when its base hash equals its own text (R1), so a stale delta is never
// applied on a mismatched base. The test checks that any late edit arrives intact and in send order.
// The degradation is logged ("real-time degraded") and counted in realtime_pubsub_errors_total (2c, B11).
const test = require('node:test');
const assert = require('node:assert/strict');
const { compose, up, inspect, run, status, baseUrl } = require('../helpers/compose');
const { register, rawCall } = require('../helpers/http');
const { connected, join, record, closeAll, sleep, until, p95 } = require('../helpers/realtime');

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
  const a1 = await connected(app1, user.cookie, origin);
  const b1 = await connected(app1, user.cookie, origin);
  const a2 = await connected(app2, user.cookie, origin);
  const c1 = await connected(app1, user.cookie, origin);
  for (const [s, d] of [[a1, x], [b1, x], [a2, x], [c1, y]]) {
    assert.deepEqual(await join(s, d.id), { ok: true });
  }
  const logs = { b1: record(b1, ['edit']), a2: record(a2, ['edit']), c1: record(c1, ['edit', 'saved']) };
  const sentAt = new Map();
  const send = (text) => {
    sentAt.set(text, performance.now());
    a1.emit('edit', { docId: x.id, base: 'a'.repeat(64), from: 0, to: 0, text });
  };
  const latencies = (log, prefix) => log.filter((e) => e.msg.text.startsWith(prefix)).map((e) => e.at - sentAt.get(e.msg.text));

  // Baseline: both peers get edits.
  for (let i = 0; i < 20; i++) {
    send('baseline ' + i);
    await sleep(50);
  }
  assert.ok(await until(() => logs.b1.length === 20 && logs.a2.length === 20), name + ': baseline delivered');
  const baselineP95 = p95(latencies(logs.b1, 'baseline'));

  const before = { app1: await startedAt('app1'), app2: await startedAt('app2'), mem1: await memoryMiB('app1'), pubsubErrors: await pubsubErrorCount() };
  let outageP95;
  try {
    await breakRedis(); // inside try: a failure half-way through breaking Redis is still restored
    await sleep(500);
    for (let i = 0; i < 50; i++) {
      send('outage ' + i);
      await sleep(100);
    }
    assert.ok(await until(() => latencies(logs.b1, 'outage').length === 50, 3000), name + ': the same-replica peer got all 50');
    outageP95 = p95(latencies(logs.b1, 'outage'));
    console.log(name + ': same-replica p95 baseline ' + baselineP95.toFixed(1) + ' ms, during outage ' + outageP95.toFixed(1) + ' ms');
    assert.ok(outageP95 < 500, 'NFR2 holds for the same-replica peer');
    assert.ok(outageP95 < baselineP95 + 50, 'local delivery does not wait for the publish');
    assert.equal(latencies(logs.a2, 'outage').length, 0, 'the other replica gets nothing during the outage');
    assert.deepEqual(logs.c1, [], 'nothing leaks into another room');

    // Both replicas healthy, not restarted; REST and new handshakes work.
    assert.equal(await status(app1 + '/healthz'), 200);
    assert.equal(await status(app2 + '/healthz'), 200);
    const put = await rawCall(baseUrl, 'PUT', '/api/docs/' + x.id, { body: { content: name, version: 1 }, cookie: user.cookie });
    assert.equal(put.status, 200);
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

  // Recovery: cross-replica delivery resumes within 10 s.
  const t0 = Date.now();
  let n = 0;
  const resumed = await until(async () => {
    send('recovery ' + n++);
    await sleep(100);
    return latencies(logs.a2, 'recovery').length > 0;
  }, 10000, 0);
  console.log(name + ': cross-replica delivery resumed after ' + (Date.now() - t0) + ' ms');
  assert.ok(resumed, 'cross-replica delivery resumed within 10 s');
  await sleep(500);
  // B1: late outage edits are allowed (paused Redis), but they are unchanged and in order, so R1 either
  // applies them in sequence on a matching base or makes the tab resync; it never applies one blindly.
  const late = logs.a2.filter((e) => e.msg.text.startsWith('outage')).map((e) => e.msg);
  console.log(name + ': ' + late.length + ' outage edits arrived late on the other replica');
  const order = late.map((m) => Number(m.text.split(' ')[1]));
  assert.deepEqual(order, [...order].sort((a, b) => a - b), 'late edits keep send order');
  for (const m of late) {
    assert.deepEqual(m, { docId: x.id, base: 'a'.repeat(64), from: 0, to: 0, text: m.text }, 'late edits are unchanged (base included)');
  }
  if (name === 'stopped') {
    assert.equal(late.length, 0, 'a stopped Redis drops outage publishes (nothing is queued)');
  }
  for (const s of [a1, b1, a2, c1]) s.disconnect();
}

test('Redis stopped: only cross-replica live updates degrade; everything else keeps working', async () => {
  await scenario('stopped', () => compose(['stop', 'redis']), () => compose(['start', 'redis']));
});

test('Redis hung (paused): the same, and local delivery stays at baseline latency', async () => {
  await scenario('paused', () => compose(['pause', 'redis']), () => compose(['unpause', 'redis']));
});
