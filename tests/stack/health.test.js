// AC4 (FR4): the health signal says "healthy" when the system is up and detects storage loss.
const test = require('node:test');
const assert = require('node:assert/strict');
const { compose, up, inspect, sleep, waitFor, status, baseUrl } = require('../helpers/compose');
const { api } = require('../helpers/http');

const client = api(baseUrl);
const replicaHealth = (name) => status(baseUrl + '/_replica/' + name + '/healthz');
const bothReplicas = (code) => async () =>
  (await replicaHealth('app1')) === code && (await replicaHealth('app2')) === code;
const dockerHealth = (service) => inspect(service, '{{.State.Health.Status}}');
const restarts = async (service) => Number(await inspect(service, '{{.RestartCount}}'));

test('/healthz is 200 when healthy, 503 within 3 s when the database stops, 200 again after it returns', async () => {
  await up();
  try {
    // Healthy.
    assert.equal(await status(baseUrl + '/healthz'), 200, 'through nginx');
    assert.equal(await replicaHealth('app1'), 200);
    assert.equal(await replicaHealth('app2'), 200);
    assert.equal(await dockerHealth('app1'), 'healthy');
    assert.equal(await dockerHealth('app2'), 'healthy');
    const restartsBefore = [await restarts('app1'), await restarts('app2')];
    await client.cookie(); // Phase 2: sign in while the database is up (signing in needs it)

    // Storage lost.
    await compose(['stop', 'db']);
    const detected = await waitFor(bothReplicas(503), 3000, 100);
    console.log('storage loss detected by /healthz after ' + detected + ' ms');
    assert.notEqual(detected, null, 'both replicas report 503 within 3 s of the database stopping');
    assert.equal(await status(baseUrl + '/healthz'), 503, 'also through nginx');
    const list = await client.get('/api/docs');
    assert.equal(list.status, 503);
    assert.deepEqual(list.body, { error: 'Storage unavailable' });

    // Docker's own view follows /healthz (status only; the restart policy ignores health).
    const unhealthy = await waitFor(async () => (await dockerHealth('app1')) === 'unhealthy', 30000, 500);
    console.log('docker marked app1 unhealthy after ' + unhealthy + ' ms');
    assert.notEqual(unhealthy, null, 'Docker health status turns unhealthy');
    assert.deepEqual([await restarts('app1'), await restarts('app2')], restartsBefore, 'unhealthy replicas are not restarted');

    // Storage back.
    await compose(['start', 'db']);
    const recovered = await waitFor(bothReplicas(200), 30000, 250);
    console.log('both replicas healthy again ' + recovered + ' ms after the database started');
    assert.notEqual(recovered, null, 'replicas report healthy again');
    assert.notEqual(await waitFor(async () => (await dockerHealth('app1')) === 'healthy', 30000, 500), null);
    assert.equal(await status(baseUrl + '/healthz'), 200);
    assert.equal((await client.post('/api/docs', { title: 'after storage loss' })).status, 201);
  } finally {
    await compose(['start', 'db']).catch(() => {});
    await sleep(500);
  }
});
