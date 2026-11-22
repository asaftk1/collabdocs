// Postgres-only checks of changeAccess (P4-D5 5c (i), P4-D7b 7b-4), run inside the app image by
// tests/stack/storage-phase4.test.js. The shared contract's "two concurrent shares" case cannot force the two
// transactions to overlap, so it passes even without the lock (4b reviewer finding 1, mutation-checked).
// Here a second database session holds the row lock on purpose, so the result does not depend on timing:
//   1. the row lock: changeAccess waits for a transaction that holds the document row, and its decide()
//      sees that transaction's committed grant (without FOR UPDATE it would not wait and would not see it);
//   2. rollback (reviewer finding 2): after decide() throws, no connection is left "idle in transaction".
const { test, after } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { Client } = require('pg');
const { createPostgresStorage } = require('../../src/infrastructure/adapters/postgres');

const connectionString = process.env.DATABASE_URL;
const storage = createPostgresStorage({ connectionString, onIdleError: (err) => console.error(err.message) });
const other = new Client({ connectionString });
after(async () => {
  await other.end();
  await storage.close();
});

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function newUser() {
  const id = crypto.randomUUID();
  await storage.users.createIfAbsent({ id, email: 'lock-' + id + '@example.test', workosUserId: 'user_' + id });
  return id;
}

test('postgres: changeAccess waits for the row lock and its decide sees the other transaction\'s grant', async () => {
  await other.connect();
  const owner = await newUser();
  const id = crypto.randomUUID();
  await storage.documents.create({ id, title: 'lock', ownerId: owner, now: new Date() });
  const [held, mine] = [await newUser(), await newUser()];

  await other.query('BEGIN');
  await other.query('SELECT id FROM documents WHERE id = $1 FOR UPDATE', [id]);
  await other.query("INSERT INTO document_access (document_id, user_id, level, granted_at) VALUES ($1, $2, 'viewer', now())", [id, held]);

  let settled = false;
  let seen = null;
  const share = storage.documents
    .changeAccess(id, (state) => {
      seen = state.collaborators.map((c) => c.userId);
      return { grant: { userId: mine, level: 'viewer', grantedAt: new Date() } };
    })
    .finally(() => {
      settled = true;
    });
  await sleep(500);
  assert.equal(settled, false, 'changeAccess must wait while another transaction holds the document row');
  await other.query('COMMIT');
  await share;
  assert.deepEqual(seen, [held], 'decide ran after the other transaction committed, and saw its grant');
  assert.equal((await storage.documents.load(id)).collaborators.length, 2);
});

test('postgres: after decide throws, the transaction is rolled back (no connection idle in a transaction)', async () => {
  const owner = await newUser();
  const id = crypto.randomUUID();
  await storage.documents.create({ id, title: 'rollback', ownerId: owner, now: new Date() });
  await assert.rejects(
    storage.documents.changeAccess(id, () => {
      throw new Error('rule');
    }),
    /rule/
  );
  const { rows } = await other.query(
    "SELECT count(*)::int AS n FROM pg_stat_activity WHERE datname = current_database() AND state LIKE 'idle in transaction%'"
  );
  assert.equal(rows[0].n, 0);
});
