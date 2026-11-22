// Contract of SessionRepository (src/infrastructure/ports/storage.js); see documents.contract.js for how it runs.
// Expiry boundaries use maxAgeSeconds 0 and negative values, so no case has to wait on the real clock.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { StorageUnavailableError } = require('../../src/infrastructure/errors');

const newHash = () => crypto.randomBytes(32).toString('hex');

async function newUser(storage) {
  const id = crypto.randomUUID();
  await storage.users.createIfAbsent({ id, email: 'session-' + id + '@example.test', workosUserId: 'user_' + id });
  return id;
}

module.exports = function sessionsContract(label, make) {
  test(label + ': a created session is live; an unknown hash is not', async () => {
    const { storage } = await make();
    const userId = await newUser(storage);
    const hash = newHash();
    await storage.sessions.create({ tokenHash: hash, userId, maxAgeSeconds: 3600, workosSessionId: 'session_x' });
    assert.deepEqual(await storage.sessions.findLive(hash), { userId });
    assert.equal(await storage.sessions.findLive(newHash()), null);
  });

  test(label + ': expiry boundary: a session whose expiry is now or in the past is not live', async () => {
    const { storage } = await make();
    const userId = await newUser(storage);
    const atNow = newHash();
    const past = newHash();
    await storage.sessions.create({ tokenHash: atNow, userId, maxAgeSeconds: 0, workosSessionId: null });
    await storage.sessions.create({ tokenHash: past, userId, maxAgeSeconds: -60, workosSessionId: null });
    assert.equal(await storage.sessions.findLive(atNow), null);
    assert.equal(await storage.sessions.findLive(past), null);
  });

  test(label + ': liveTokenHashes returns the live ones among the given hashes', async () => {
    const { storage } = await make();
    const userId = await newUser(storage);
    const live = newHash();
    const expired = newHash();
    await storage.sessions.create({ tokenHash: live, userId, maxAgeSeconds: 3600, workosSessionId: null });
    await storage.sessions.create({ tokenHash: expired, userId, maxAgeSeconds: -1, workosSessionId: null });
    const result = await storage.sessions.liveTokenHashes([live, expired, newHash()]);
    assert.ok(result instanceof Set);
    assert.deepEqual([...result], [live]);
    assert.equal((await storage.sessions.liveTokenHashes([])).size, 0);
  });

  test(label + ': deleteByTokenHash returns the WorkOS session id once, then null', async () => {
    const { storage } = await make();
    const userId = await newUser(storage);
    const withWorkos = newHash();
    const without = newHash();
    await storage.sessions.create({ tokenHash: withWorkos, userId, maxAgeSeconds: 3600, workosSessionId: 'session_abc' });
    await storage.sessions.create({ tokenHash: without, userId, maxAgeSeconds: 3600, workosSessionId: null });
    assert.deepEqual(await storage.sessions.deleteByTokenHash(withWorkos), { workosSessionId: 'session_abc' });
    assert.equal(await storage.sessions.deleteByTokenHash(withWorkos), null);
    assert.equal(await storage.sessions.findLive(withWorkos), null);
    assert.deepEqual(await storage.sessions.deleteByTokenHash(without), { workosSessionId: null });
  });

  test(label + ': deleteExpiredForUser removes only that user\'s expired sessions', async () => {
    const { storage } = await make();
    const a = await newUser(storage);
    const b = await newUser(storage);
    const aLive = newHash();
    const aExpired = newHash();
    const bExpired = newHash();
    await storage.sessions.create({ tokenHash: aLive, userId: a, maxAgeSeconds: 3600, workosSessionId: null });
    await storage.sessions.create({ tokenHash: aExpired, userId: a, maxAgeSeconds: -1, workosSessionId: null });
    await storage.sessions.create({ tokenHash: bExpired, userId: b, maxAgeSeconds: -1, workosSessionId: null });
    await storage.sessions.deleteExpiredForUser(a);
    assert.deepEqual(await storage.sessions.findLive(aLive), { userId: a });
    assert.equal(await storage.sessions.deleteByTokenHash(aExpired), null, 'A\'s expired session is gone');
    assert.notEqual(await storage.sessions.deleteByTokenHash(bExpired), null, 'B\'s expired session is kept');
  });

  test(label + ': a session for an unknown user is a storage error (foreign key)', async () => {
    const { storage } = await make();
    await assert.rejects(
      storage.sessions.create({ tokenHash: newHash(), userId: crypto.randomUUID(), maxAgeSeconds: 60, workosSessionId: null }),
      StorageUnavailableError
    );
  });
};
