// Phase 2b, B2: the session sweep. A socket whose session disappeared without the logout broadcast
// reaching it (logout while Redis is down) or whose session expired while connected is disconnected by
// the next sweep of its replica. A socket with a valid session stays. While the database is down the
// sweep disconnects nobody. The test stack sweeps every 2 s (SESSION_SWEEP_MS); production uses 60 s.
const test = require('node:test');
const assert = require('node:assert/strict');
const { compose, up, sleep, waitFor, status, baseUrl } = require('../helpers/compose');
const { rawCall, register } = require('../helpers/http');
const { connected, join, closeAll, until } = require('../helpers/realtime');

test.after(closeAll);
const origin = { origin: baseUrl };

async function psql(sql) {
  const { stdout } = await compose(['exec', '-T', 'db', 'sh', '-c', `psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -At -c "${sql}"`]);
  return stdout.trim();
}

const tokenHash = (cookie) => require('node:crypto').createHash('sha256').update(/sid=([^;]+)/.exec(cookie)[1]).digest('hex');

test('sweep: sockets of a deleted or expired session are disconnected on both replicas; valid sessions stay; database down disconnects nobody', async () => {
  await up();
  const loggedOut = await register(baseUrl);
  const expired = await register(baseUrl);
  const valid = await register(baseUrl);
  const sockets = {};
  for (const [name, user] of [['loggedOut', loggedOut], ['expired', expired], ['valid', valid]]) {
    const doc = (await rawCall(baseUrl, 'POST', '/api/docs', { body: { title: name }, cookie: user.cookie })).body;
    sockets[name] = [];
    for (const replica of ['app1', 'app2']) {
      const s = await connected(baseUrl + '/_replica/' + replica, user.cookie, origin);
      assert.deepEqual(await join(s, doc.id), { ok: true });
      sockets[name].push(s);
    }
  }

  // Database down first: the sweep fails and must not disconnect anyone, even a dead session.
  await psql(`DELETE FROM sessions WHERE token_hash = '${tokenHash(loggedOut.cookie)}'`);
  await compose(['stop', 'db']);
  try {
    await sleep(5000); // more than two sweeps
    for (const list of Object.values(sockets)) {
      for (const s of list) assert.equal(s.connected, true, 'database down: nobody is disconnected');
    }
  } finally {
    await compose(['start', 'db']);
    assert.ok(await waitFor(async () => (await status(baseUrl + '/_replica/app1/healthz')) === 200 && (await status(baseUrl + '/_replica/app2/healthz')) === 200, 60000));
  }

  // Database back: the logged-out session's sockets go; then an expiry while connected.
  assert.ok(await until(() => sockets.loggedOut.every((s) => !s.connected), 10000), 'deleted session: sockets disconnected on both replicas');
  await psql(`UPDATE sessions SET expires_at = now() - interval '1 second' WHERE token_hash = '${tokenHash(expired.cookie)}'`);
  assert.ok(await until(() => sockets.expired.every((s) => !s.connected), 10000), 'expired session: sockets disconnected on both replicas');
  await sleep(3000);
  assert.ok(sockets.valid.every((s) => s.connected), 'a valid session stays connected');
});
