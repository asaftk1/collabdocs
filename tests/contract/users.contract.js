// Contract of UserRepository and of the storage's ping (src/infrastructure/ports/storage.js); see documents.contract.js.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { StorageUnavailableError } = require('../../src/infrastructure/errors');

const fresh = () => {
  const id = crypto.randomUUID();
  return { id, email: 'user-' + id + '@example.test', workosUserId: 'user_' + id };
};

module.exports = function usersContract(label, make) {
  test(label + ': createIfAbsent returns the id; findById and findByWorkosId find the user', async () => {
    const { storage } = await make();
    const u = fresh();
    assert.equal(await storage.users.createIfAbsent(u), u.id);
    assert.deepEqual(await storage.users.findById(u.id), { id: u.id, email: u.email });
    assert.deepEqual(await storage.users.findByWorkosId(u.workosUserId), { id: u.id });
  });

  test(label + ': unknown users are null', async () => {
    const { storage } = await make();
    assert.equal(await storage.users.findById(crypto.randomUUID()), null);
    assert.equal(await storage.users.findByWorkosId('user_unknown_' + crypto.randomUUID()), null);
  });

  test(label + ': an email already in use gives null and writes nothing', async () => {
    const { storage } = await make();
    const first = fresh();
    await storage.users.createIfAbsent(first);
    const second = { ...fresh(), email: first.email };
    assert.equal(await storage.users.createIfAbsent(second), null);
    assert.equal(await storage.users.findByWorkosId(second.workosUserId), null);
    assert.equal(await storage.users.findById(second.id), null);
  });

  test(label + ': the same WorkOS id again gives null', async () => {
    const { storage } = await make();
    const first = fresh();
    await storage.users.createIfAbsent(first);
    assert.equal(await storage.users.createIfAbsent({ ...fresh(), workosUserId: first.workosUserId }), null);
    assert.deepEqual(await storage.users.findByWorkosId(first.workosUserId), { id: first.id });
  });

  test(label + ': the user-creation race: one of two concurrent first logins creates the row', async () => {
    const { storage } = await make();
    const base = fresh();
    const other = { ...fresh(), email: base.email, workosUserId: base.workosUserId };
    const results = await Promise.all([storage.users.createIfAbsent(base), storage.users.createIfAbsent(other)]);
    const created = results.filter(Boolean);
    assert.equal(created.length, 1);
    assert.deepEqual(await storage.users.findByWorkosId(base.workosUserId), { id: created[0] });
  });

  test(label + ': an email that is not lower case is a storage error (the users.email CHECK)', async () => {
    const { storage } = await make();
    await assert.rejects(storage.users.createIfAbsent({ ...fresh(), email: 'Upper@Example.test' }), StorageUnavailableError);
  });

  test(label + ': ping answers', async () => {
    const { storage } = await make();
    await storage.ping();
  });
};
