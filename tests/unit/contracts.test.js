// AC3 (P3-D4): the shared storage and identity contracts on the in-memory implementations, plus the storage
// fault switch. The same contract files run against real Postgres and against the real WorkOS adapter with the
// HTTP fake WorkOS in tests/stack/contracts.test.js.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { createMemoryStorage, createFakeClock } = require('../fakes/memory-storage');
const { StorageUnavailableError } = require('../../src/infrastructure/errors');
const documentsContract = require('../contract/documents.contract');
const sessionsContract = require('../contract/sessions.contract');
const usersContract = require('../contract/users.contract');
const identityContract = require('../contract/identity.contract');
const { createMemoryIdentity } = require('../fakes/memory-identity');

function make() {
  const clock = createFakeClock();
  return { storage: createMemoryStorage({ clock }), tick: async () => clock.advance(5) };
}

documentsContract('memory', make);
sessionsContract('memory', make);
usersContract('memory', make);
identityContract('memory', async () => ({ identity: createMemoryIdentity() }));

test('memory: the fake clock drives expiry', async () => {
  const { storage, tick } = make();
  const userId = crypto.randomUUID();
  await storage.users.createIfAbsent({ id: userId, email: 'clock@example.test', workosUserId: 'user_clock' });
  await storage.sessions.create({ tokenHash: 'h', userId, maxAgeSeconds: 0.01, workosSessionId: null });
  assert.deepEqual(await storage.sessions.findLive('h'), { userId });
  await tick(); // 5 ms
  assert.deepEqual(await storage.sessions.findLive('h'), { userId });
  await tick(); // 10 ms: the expiry is now, so not live
  assert.equal(await storage.sessions.findLive('h'), null);
});

test('memory: fault switch: down fails every call, failNext fails only the next ones', async () => {
  const { storage } = make();
  storage.down = true;
  await assert.rejects(storage.ping(), StorageUnavailableError);
  await assert.rejects(storage.sessions.findLive('x'), StorageUnavailableError);
  await assert.rejects(storage.users.findById('x'), StorageUnavailableError);
  storage.down = false;
  await storage.ping();
  storage.failNext(2);
  await assert.rejects(storage.ping(), StorageUnavailableError);
  await assert.rejects(storage.documents.listForUser('x'), StorageUnavailableError);
  assert.deepEqual(await storage.documents.listForUser('x'), []);
});
