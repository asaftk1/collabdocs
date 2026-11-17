// Contract of DocumentRepository (src/ports/storage.js), the executable definition of the interface
// (P3-D4). The same cases run on the in-memory implementation (tests/unit/contracts.test.js) and on the
// real Postgres adapter (tests/stack/contracts.test.js), so drift between the two fails a test.
//
// make() returns { storage, tick }: tick() lets time pass (the fake clock advances; on Postgres it waits).
const { test } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { StorageUnavailableError } = require('../../src/errors');

async function newUser(storage) {
  const id = crypto.randomUUID();
  await storage.users.createIfAbsent({ id, email: 'doc-' + id + '@example.test', workosUserId: 'user_' + id });
  return id;
}

async function rejectsAsProgrammingError(promise) {
  await assert.rejects(promise, (err) => !(err instanceof StorageUnavailableError) && err instanceof Error);
}

module.exports = function documentsContract(label, make) {
  test(label + ': create, then findOne with the owner condition', async () => {
    const { storage } = await make();
    const ownerId = await newUser(storage);
    const id = crypto.randomUUID();
    const doc = await storage.documents.create({ id, title: 'T', ownerId });
    assert.equal(doc.id, id);
    assert.equal(doc.title, 'T');
    assert.equal(doc.content, '');
    assert.equal(doc.version, 1);
    assert.equal(doc.ownerId, ownerId);
    assert.ok(doc.createdAt instanceof Date && doc.updatedAt instanceof Date);
    assert.equal(doc.createdAt.getTime(), doc.updatedAt.getTime());
    assert.deepEqual(await storage.documents.findOne({ id, ownerId }), doc);
  });

  test(label + ': ids are matched without regard to case and returned in lower case (uuid columns)', async () => {
    const { storage } = await make();
    const ownerId = await newUser(storage);
    const id = crypto.randomUUID();
    await storage.documents.create({ id, title: 'T', ownerId });
    const found = await storage.documents.findOne({ id: id.toUpperCase(), ownerId: ownerId.toUpperCase() });
    assert.equal(found.id, id);
    assert.equal(found.ownerId, ownerId);
  });

  test(label + ': the repository has no ownership rule; the condition decides (another owner gets null)', async () => {
    const { storage } = await make();
    const a = await newUser(storage);
    const b = await newUser(storage);
    const id = crypto.randomUUID();
    await storage.documents.create({ id, title: 'A', ownerId: a });
    assert.equal(await storage.documents.findOne({ id, ownerId: b }), null);
    assert.equal((await storage.documents.findOne({ id })).ownerId, a);
  });

  test(label + ': list returns only matching summaries, newest updatedAt first', async () => {
    const { storage, tick } = await make();
    const a = await newUser(storage);
    const b = await newUser(storage);
    const first = await storage.documents.create({ id: crypto.randomUUID(), title: 'first', ownerId: a });
    await tick();
    await storage.documents.create({ id: crypto.randomUUID(), title: 'second', ownerId: a });
    await storage.documents.create({ id: crypto.randomUUID(), title: 'other user', ownerId: b });
    await tick();
    await storage.documents.updateWhere({ id: first.id, ownerId: a, version: 1 }, { content: 'x', version: 2 });
    const list = await storage.documents.list({ ownerId: a });
    assert.deepEqual(list.map((d) => d.title), ['first', 'second']);
    for (const summary of list) {
      assert.deepEqual(Object.keys(summary).sort(), ['id', 'title', 'updatedAt']);
      assert.ok(summary.updatedAt instanceof Date);
    }
    assert.deepEqual(await storage.documents.list({ ownerId: await newUser(storage) }), []);
  });

  test(label + ': updateWhere is a conditional write: matching version updates, stale version or other owner gets null', async () => {
    const { storage, tick } = await make();
    const a = await newUser(storage);
    const b = await newUser(storage);
    const doc = await storage.documents.create({ id: crypto.randomUUID(), title: 'T', ownerId: a });
    await tick();
    const updated = await storage.documents.updateWhere({ id: doc.id, ownerId: a, version: 1 }, { content: 'one', version: 2 });
    assert.equal(updated.content, 'one');
    assert.equal(updated.version, 2);
    assert.ok(updated.updatedAt > doc.updatedAt, 'the repository sets updatedAt itself');
    assert.equal(updated.createdAt.getTime(), doc.createdAt.getTime());
    assert.equal(await storage.documents.updateWhere({ id: doc.id, ownerId: a, version: 1 }, { content: 'stale', version: 2 }), null);
    assert.equal(await storage.documents.updateWhere({ id: doc.id, ownerId: b, version: 2 }, { content: 'foreign', version: 3 }), null);
    const stored = await storage.documents.findOne({ id: doc.id, ownerId: a });
    assert.equal(stored.content, 'one');
    assert.equal(stored.version, 2);
  });

  test(label + ': two concurrent writes with the same version: exactly one wins', async () => {
    const { storage } = await make();
    const a = await newUser(storage);
    const doc = await storage.documents.create({ id: crypto.randomUUID(), title: 'T', ownerId: a });
    const results = await Promise.all(
      ['x', 'y', 'z'].map((content) => storage.documents.updateWhere({ id: doc.id, ownerId: a, version: 1 }, { content, version: 2 }))
    );
    const winners = results.filter(Boolean);
    assert.equal(winners.length, 1);
    const stored = await storage.documents.findOne({ id: doc.id, ownerId: a });
    assert.equal(stored.version, 2);
    assert.equal(stored.content, winners[0].content);
  });

  test(label + ': deleteWhere returns the count; another owner deletes nothing', async () => {
    const { storage } = await make();
    const a = await newUser(storage);
    const b = await newUser(storage);
    const doc = await storage.documents.create({ id: crypto.randomUUID(), title: 'T', ownerId: a });
    assert.equal(await storage.documents.deleteWhere({ id: doc.id, ownerId: b }), 0);
    assert.ok(await storage.documents.findOne({ id: doc.id, ownerId: a }));
    assert.equal(await storage.documents.deleteWhere({ id: doc.id, ownerId: a }), 1);
    assert.equal(await storage.documents.deleteWhere({ id: doc.id, ownerId: a }), 0);
    assert.equal(await storage.documents.findOne({ id: doc.id, ownerId: a }), null);
  });

  test(label + ': conditions are equality on id, ownerId, version only; unknown, undefined or empty is a programming error', async () => {
    const { storage } = await make();
    const a = await newUser(storage);
    const doc = await storage.documents.create({ id: crypto.randomUUID(), title: 'T', ownerId: a });
    const d = storage.documents;
    await rejectsAsProgrammingError(d.findOne({ id: doc.id, title: 'T' }));
    await rejectsAsProgrammingError(d.findOne({ id: doc.id, ownerId: undefined }));
    for (const call of [() => d.list({}), () => d.findOne({}), () => d.deleteWhere({}), () => d.updateWhere({}, { content: 'x' })]) {
      await rejectsAsProgrammingError(call());
    }
    await rejectsAsProgrammingError(d.updateWhere({ id: doc.id }, { title: 'renamed' }));
    await rejectsAsProgrammingError(d.updateWhere({ id: doc.id }, {}));
    const stored = await d.findOne({ id: doc.id, ownerId: a });
    assert.equal(stored.title, 'T');
    assert.equal(stored.version, 1, 'nothing was written');
  });

  test(label + ': a version past the integer limit is a storage error, and nothing changes', async () => {
    const { storage } = await make();
    const a = await newUser(storage);
    const doc = await storage.documents.create({ id: crypto.randomUUID(), title: 'T', ownerId: a });
    await assert.rejects(
      storage.documents.updateWhere({ id: doc.id, ownerId: a, version: 1 }, { content: 'x', version: 2147483648 }),
      StorageUnavailableError
    );
    assert.equal((await storage.documents.findOne({ id: doc.id, ownerId: a })).version, 1);
    // Also when no row matches the condition: the value itself is out of range. This is why the PUT handler
    // never sends version 2147483648: at the limit it only reads (src/http/routes/docs.js, decided in 3b).
    await assert.rejects(
      storage.documents.updateWhere({ id: doc.id, ownerId: a, version: 2147483647 }, { content: 'x', version: 2147483648 }),
      StorageUnavailableError
    );
  });

  test(label + ': creating a document for an unknown owner is a storage error (foreign key)', async () => {
    const { storage } = await make();
    await assert.rejects(
      storage.documents.create({ id: crypto.randomUUID(), title: 'T', ownerId: crypto.randomUUID() }),
      StorageUnavailableError
    );
  });
};
