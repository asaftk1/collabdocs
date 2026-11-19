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

  // ----- Phase 4 (P4-D7b 7b-1 to 7b-4): the plain-data methods. Added in 4b next to the Phase 3 methods above,
  // which 4c removes with their cases (approved 2026-11-19, point 1). Every time is passed in (point 6). -----

  const T = (offsetMs) => new Date(Date.parse('2026-11-19T10:00:00.000Z') + offsetMs);
  const revision = (over) => ({
    number: 1, content: 'old', savedBy: null, kind: 'checkpoint', restoredFrom: null, docVersion: 1, createdAt: T(0), ...over
  });

  async function newDoc(storage, ownerId, now = T(0), title = 'P4') {
    const id = crypto.randomUUID();
    await storage.documents.create({ id, title, ownerId, now });
    return id;
  }

  test(label + ': P4 create stores the passed time and load returns the full state', async () => {
    const { storage } = await make();
    const owner = await newUser(storage);
    const id = await newDoc(storage, owner, T(1000));
    assert.deepEqual(await storage.documents.load(id), {
      id, title: 'P4', ownerId: owner, content: '', version: 1, createdAt: T(1000), updatedAt: T(1000), collaborators: [],
      lastRevisionNumber: null, lastRevisionAt: null, lastRevisionVersion: null, lastSavedBy: owner
    });
    assert.equal(await storage.documents.load(crypto.randomUUID()), null);
  });

  test(label + ': P4 every stored time is the passed now: createdAt <= updatedAt after create and save (point 6)', async () => {
    const { storage } = await make();
    const owner = await newUser(storage);
    const id = await newDoc(storage, owner, T(0));
    let state = await storage.documents.load(id);
    assert.ok(state.createdAt <= state.updatedAt);
    await storage.documents.saveContent({ id, expectedVersion: 1, content: 'a', savedBy: owner, now: T(1), revisions: [] });
    state = await storage.documents.load(id);
    assert.ok(state.createdAt <= state.updatedAt);
    assert.equal(state.updatedAt.getTime(), T(1).getTime());
  });

  test(label + ': P4 the Phase 3 create (no now) and updateWhere use one clock too: createdAt <= updatedAt (point 6; removed in 4c)', async () => {
    const { storage, tick } = await make();
    const owner = await newUser(storage);
    const doc = await storage.documents.create({ id: crypto.randomUUID(), title: 'T', ownerId: owner });
    await tick();
    const updated = await storage.documents.updateWhere({ id: doc.id, ownerId: owner, version: 1 }, { content: 'x', version: 2 });
    assert.ok(updated.createdAt <= updated.updatedAt);
    const state = await storage.documents.load(doc.id);
    assert.ok(state.createdAt <= state.updatedAt);
  });

  test(label + ': P4 saveContent: conditional write, new values returned, no revision when none is given', async () => {
    const { storage } = await make();
    const owner = await newUser(storage);
    const editor = await newUser(storage);
    const id = await newDoc(storage, owner);
    const saved = await storage.documents.saveContent({ id, expectedVersion: 1, content: 'hello', savedBy: editor, now: T(60000), revisions: [] });
    assert.deepEqual(
      [saved.content, saved.version, saved.updatedAt.getTime(), saved.lastSavedBy, saved.lastRevisionNumber],
      ['hello', 2, T(60000).getTime(), editor, null]
    );
    assert.deepEqual(await storage.revisions.list(id), []);
    const state = await storage.documents.load(id);
    assert.deepEqual([state.content, state.version, state.lastSavedBy], ['hello', 2, editor]);
  });

  test(label + ': P4 saveContent records the given revision with the replaced text, in the same write', async () => {
    const { storage } = await make();
    const owner = await newUser(storage);
    const id = await newDoc(storage, owner);
    await storage.documents.saveContent({ id, expectedVersion: 1, content: 'good', savedBy: owner, now: T(1), revisions: [] });
    const rev = revision({ content: 'good', savedBy: owner, docVersion: 2, createdAt: T(600000) });
    const saved = await storage.documents.saveContent({ id, expectedVersion: 2, content: 'bad', savedBy: owner, now: T(600000), revisions: [rev] });
    assert.deepEqual([saved.content, saved.version, saved.lastRevisionNumber, saved.lastRevisionAt.getTime(), saved.lastRevisionVersion], ['bad', 3, 1, T(600000).getTime(), 2]);
    assert.deepEqual(await storage.revisions.get(id, 1), { docId: id, ...rev });
    const { content, ...summary } = rev;
    assert.deepEqual(await storage.revisions.list(id), [{ docId: id, ...summary }]);
    assert.equal(await storage.revisions.get(id, 2), null);
  });

  test(label + ': P4 a stale version (409) or a missing document writes nothing, not even the revision (7b-4)', async () => {
    const { storage } = await make();
    const owner = await newUser(storage);
    const id = await newDoc(storage, owner);
    await storage.documents.saveContent({ id, expectedVersion: 1, content: 'v2', savedBy: owner, now: T(1), revisions: [] });
    const rev = revision({ content: 'v2', docVersion: 2 });
    assert.equal(await storage.documents.saveContent({ id, expectedVersion: 1, content: 'lost', savedBy: owner, now: T(2), revisions: [rev] }), null);
    assert.deepEqual(await storage.revisions.list(id), []);
    const state = await storage.documents.load(id);
    assert.deepEqual([state.content, state.version, state.lastRevisionNumber], ['v2', 2, null]);
    assert.equal(await storage.documents.saveContent({ id: crypto.randomUUID(), expectedVersion: 1, content: 'x', savedBy: owner, now: T(2), revisions: [rev] }), null);
  });

  test(label + ': P4 a restore writes two revisions in one save; a duplicate revision number writes nothing', async () => {
    const { storage } = await make();
    const owner = await newUser(storage);
    const id = await newDoc(storage, owner);
    await storage.documents.saveContent({ id, expectedVersion: 1, content: 'one', savedBy: owner, now: T(1), revisions: [] });
    await storage.documents.saveContent({ id, expectedVersion: 2, content: 'two', savedBy: owner, now: T(2), revisions: [revision({ content: 'one', docVersion: 2 })] });
    const rows = [
      revision({ number: 2, content: 'two', savedBy: owner, kind: 'before_restore', docVersion: 3, createdAt: T(3) }),
      revision({ number: 3, content: 'one', savedBy: owner, kind: 'restore', restoredFrom: 1, docVersion: 4, createdAt: T(3) })
    ];
    const saved = await storage.documents.saveContent({ id, expectedVersion: 3, content: 'one', savedBy: owner, now: T(3), revisions: rows });
    assert.deepEqual([saved.version, saved.lastRevisionNumber, saved.lastRevisionVersion], [4, 3, 4]);
    assert.deepEqual((await storage.revisions.list(id)).map((r) => [r.number, r.kind, r.restoredFrom]), [[3, 'restore', 1], [2, 'before_restore', null], [1, 'checkpoint', null]]);
    await assert.rejects(
      storage.documents.saveContent({ id, expectedVersion: 4, content: 'x', savedBy: owner, now: T(4), revisions: [revision({ number: 3, docVersion: 4 })] }),
      StorageUnavailableError
    );
    const state = await storage.documents.load(id);
    assert.deepEqual([state.content, state.version], ['one', 4], 'the failed statement changed nothing');
  });

  test(label + ': P4 changeAccess writes a grant, replaces it, revokes it; listAccess shows emails', async () => {
    const { storage } = await make();
    const owner = await newUser(storage);
    const friend = await newUser(storage);
    const id = await newDoc(storage, owner);
    const grant = { userId: friend, level: 'viewer', grantedAt: T(5) };
    assert.deepEqual(await storage.documents.changeAccess(id, () => ({ grant })), { change: { grant } });
    assert.deepEqual((await storage.documents.load(id)).collaborators, [grant]);
    const email = (await storage.users.findById(friend)).email;
    assert.deepEqual(await storage.documents.listAccess(id), [{ ...grant, email }]);
    const editor = { userId: friend, level: 'editor', grantedAt: T(9) };
    await storage.documents.changeAccess(id, (state) => {
      assert.deepEqual(state.collaborators, [grant], 'decide sees the current grants');
      return { grant: editor };
    });
    assert.deepEqual((await storage.documents.load(id)).collaborators, [editor]);
    assert.deepEqual(await storage.documents.changeAccess(id, () => null), { change: null });
    await storage.documents.changeAccess(id, () => ({ revoke: friend }));
    assert.deepEqual((await storage.documents.load(id)).collaborators, []);
    let called = false;
    assert.equal(await storage.documents.changeAccess(crypto.randomUUID(), () => { called = true; }), null);
    assert.equal(called, false, 'decide is not called for a missing document');
  });

  test(label + ': P4 an error thrown by decide passes through unchanged and nothing is written', async () => {
    const { storage } = await make();
    const owner = await newUser(storage);
    const friend = await newUser(storage);
    const id = await newDoc(storage, owner);
    const rule = new Error('a domain rule said no');
    await assert.rejects(
      storage.documents.changeAccess(id, () => {
        throw rule;
      }),
      (err) => err === rule
    );
    await storage.documents.changeAccess(id, () => ({ grant: { userId: friend, level: 'editor', grantedAt: T(1) } }));
    assert.equal((await storage.documents.load(id)).collaborators.length, 1, 'the connection is usable afterwards');
  });

  // The outcome on both implementations. On Postgres the two calls need not overlap, so this case alone does
  // not prove the row lock; tests/contract/postgres-lock.run.js proves it with a held lock (reviewer finding 1).
  test(label + ': P4 two concurrent shares at 49 collaborators: exactly one succeeds (P4-D5 5c, row lock)', async () => {
    const { storage } = await make();
    const owner = await newUser(storage);
    const id = await newDoc(storage, owner);
    const users = await Promise.all(Array.from({ length: 51 }, () => newUser(storage)));
    for (const userId of users.slice(0, 49)) {
      await storage.documents.changeAccess(id, () => ({ grant: { userId, level: 'viewer', grantedAt: T(1) } }));
    }
    // A plain stand-in for the domain's cap rule: it reads the state it is given, under the lock.
    const share = (userId) =>
      storage.documents.changeAccess(id, (state) => {
        if (state.collaborators.length >= 50) throw new Error('cap');
        return { grant: { userId, level: 'viewer', grantedAt: T(2) } };
      });
    const results = await Promise.allSettled([share(users[49]), share(users[50])]);
    assert.deepEqual(results.map((r) => r.status).sort(), ['fulfilled', 'rejected']);
    assert.equal(results.find((r) => r.status === 'rejected').reason.message, 'cap');
    assert.equal((await storage.documents.load(id)).collaborators.length, 50);
  });

  test(label + ': P4 listForUser equals exactly the documents where the domain says canRead (7b-2)', async () => {
    // Approved 2026-11-19 (point 3): the only contract case that imports the domain. Comparing the list with a
    // hand-written "owner or has a grant" would only compare the SQL with a third copy of the rule; the drift
    // this test exists to catch is between the list query and the domain's canRead.
    const { Document } = require('../../src/domain/document');
    const { storage } = await make();
    const me = await newUser(storage);
    const other = await newUser(storage);
    const mine = await newDoc(storage, me, T(1), 'mine');
    const sharedViewer = await newDoc(storage, other, T(2), 'viewer');
    const sharedEditor = await newDoc(storage, other, T(3), 'editor');
    const notShared = await newDoc(storage, other, T(4), 'not shared');
    const revoked = await newDoc(storage, other, T(5), 'revoked');
    await storage.documents.changeAccess(sharedViewer, () => ({ grant: { userId: me, level: 'viewer', grantedAt: T(6) } }));
    await storage.documents.changeAccess(sharedEditor, () => ({ grant: { userId: me, level: 'editor', grantedAt: T(6) } }));
    await storage.documents.changeAccess(revoked, () => ({ grant: { userId: me, level: 'viewer', grantedAt: T(6) } }));
    await storage.documents.changeAccess(revoked, () => ({ revoke: me }));
    const candidates = [mine, sharedViewer, sharedEditor, notShared, revoked];
    const readable = [];
    for (const id of candidates) {
      if (Document.load(await storage.documents.load(id)).canRead(me)) readable.push(id);
    }
    const listed = (await storage.documents.listForUser(me)).filter((d) => candidates.includes(d.id));
    assert.deepEqual(listed.map((d) => d.id).sort(), readable.sort());
    assert.deepEqual(listed.map((d) => d.title), ['editor', 'viewer', 'mine'], 'newest updatedAt first');
  });

  test(label + ': P4 the title rule of migration 005 on the shared case table (stored form)', async () => {
    const titleCases = require('./title-cases');
    const { storage } = await make();
    const owner = await newUser(storage);
    for (const c of titleCases) {
      const create = storage.documents.create({ id: crypto.randomUUID(), title: c.value, ownerId: owner, now: T(0) });
      if (c.validStored) {
        assert.equal((await create).title, c.value, c.name);
      } else {
        await assert.rejects(create, StorageUnavailableError, c.name);
      }
    }
  });

  test(label + ': P4 delete removes the document with its grants and revisions', async () => {
    const { storage } = await make();
    const owner = await newUser(storage);
    const friend = await newUser(storage);
    const id = await newDoc(storage, owner);
    await storage.documents.saveContent({ id, expectedVersion: 1, content: 'a', savedBy: owner, now: T(1), revisions: [] });
    await storage.documents.saveContent({ id, expectedVersion: 2, content: 'b', savedBy: owner, now: T(2), revisions: [revision({ content: 'a', docVersion: 2 })] });
    await storage.documents.changeAccess(id, () => ({ grant: { userId: friend, level: 'editor', grantedAt: T(3) } }));
    assert.equal(await storage.documents.delete(id), true);
    assert.equal(await storage.documents.load(id), null);
    assert.deepEqual(await storage.revisions.list(id), []);
    assert.deepEqual(await storage.documents.listAccess(id), []);
    assert.deepEqual((await storage.documents.listForUser(friend)).filter((d) => d.id === id), []);
    assert.equal(await storage.documents.delete(id), false);
  });

  test(label + ': P4 users.findByEmail compares in lower case; poolWaiting is a count', async () => {
    const { storage } = await make();
    const id = await newUser(storage);
    const { email } = await storage.users.findById(id);
    assert.deepEqual(await storage.users.findByEmail(email.toUpperCase()), { id, email });
    assert.equal(await storage.users.findByEmail('nobody-' + crypto.randomUUID() + '@example.test'), null);
    const waiting = storage.poolWaiting();
    assert.ok(Number.isInteger(waiting) && waiting >= 0);
  });
};
