// Spike S1 (2f-1, AC-F9): the Redis adapter carries BINARY payloads across replicas, intact, in both directions.
// A real client joins a doc room on one replica; a second Socket.IO server in the OTHER replica's container
// (the app's own setupRedis and adapter, the app's node_modules) broadcasts a Buffer to 'doc:<id>'.
// No product code is involved: this decides whether Yjs updates can use the existing fan-out (P2-F1).
const test = require('node:test');
const assert = require('node:assert/strict');
const { compose, up, baseUrl } = require('../helpers/compose');
const { register, rawCall } = require('../helpers/http');
const { connected, join, closeAll, until } = require('../helpers/realtime');

test.after(closeAll);

const origin = { origin: baseUrl };
// 0..255 repeated: every byte value, so a text re-encoding would corrupt it. Sizes: tiny, and the update cap.
const script = `
const { Server } = require('socket.io');
const { setupRedis } = require('/app/src/infrastructure/adapters/redis-fanout');
const noop = () => {};
const log = Object.assign(noop, { error: noop });
const r = setupRedis(process.env.REDIS_URL, { log, metrics: { countPubsubError: noop } });
const io = new Server();
io.adapter(r.adapter);
const wait = (ms) => new Promise((x) => setTimeout(x, ms));
(async () => {
  while (!(r.pub.isReady && r.sub.isReady)) await wait(50);
  await wait(500);
  const room = 'doc:' + process.argv[1];
  for (const n of [4, 262144]) {
    const b = Buffer.alloc(n);
    for (let i = 0; i < n; i++) b[i] = i % 256;
    io.to(room).emit('s1', b, { n });
  }
  await wait(500);
  process.exit(0);
})();`;

async function oneWay(from, to) {
  const user = await register(baseUrl);
  const doc = (await rawCall(baseUrl, 'POST', '/api/docs', { body: { title: 'S1 ' + from + '>' + to }, cookie: user.cookie })).body;
  const listener = await connected(baseUrl + '/_replica/' + to, user.cookie, origin);
  assert.deepEqual(await join(listener, doc.id), { ok: true });
  const got = [];
  listener.on('s1', (payload, meta) => got.push({ payload, meta }));
  await compose(['exec', '-T', from, 'node', '-e', script, doc.id.toLowerCase()]);
  assert.ok(await until(() => got.length === 2, 5000), 'both messages arrived on ' + to);
  for (const { payload, meta } of got) {
    const bytes = Buffer.from(payload);
    assert.equal(bytes.length, meta.n);
    for (let i = 0; i < bytes.length; i++) if (bytes[i] !== i % 256) assert.fail('byte ' + i + ' differs');
  }
}

test('S1: a Buffer broadcast on app1 reaches a client on app2 byte for byte (4 B and 262144 B)', async () => {
  await up();
  await oneWay('app1', 'app2');
});

test('S1: and the other way, app2 to app1', async () => {
  await oneWay('app2', 'app1');
});
