// Contract of DocumentRepository (src/infrastructure/ports/storage.js), the executable definition of the interface
// (P3-D4). The same cases run on the in-memory implementation (tests/unit/contracts.test.js) and on the
// real Postgres adapter (tests/stack/contracts.test.js), so drift between the two fails a test.
//
// make() returns { storage, tick }: tick() lets time pass (the fake clock advances; on Postgres it waits).
const { test } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { StorageUnavailableError } = require('../../src/infrastructure/errors');

async function newUser(storage) {
  const id = crypto.randomUUID();
  await storage.users.createIfAbsent({ id, email: 'doc-' + id + '@example.test', workosUserId: 'user_' + id });
  return id;
}

module.exports = function documentsContract(label, make) {
  // 4d: findOne is gone (the last owner-conditioned method). Its claims: "create, then read back" -> this
  // case reads with load; "ids without regard to case" -> the P4 load case; "the repository has no ownership
  // rule; the condition decides" and "conditions are equality only" are retired with the conditions themselves
  // (ownership is the domain's: tests/api/sharing-rights.test.js, tests/unit/domain-access.test.js).
  test(label + ': create, then read back with load', async () => {
    const { storage } = await make();
    const ownerId = await newUser(storage);
    const id = crypto.randomUUID();
    const doc = await storage.documents.create({ id, title: 'T', ownerId, now: new Date() });
    assert.equal(doc.id, id);
    assert.equal(doc.title, 'T');
    assert.equal(doc.content, '');
    assert.equal(doc.version, 1);
    assert.equal(doc.ownerId, ownerId);
    assert.ok(doc.createdAt instanceof Date && doc.updatedAt instanceof Date);
    assert.equal(doc.createdAt.getTime(), doc.updatedAt.getTime());
    const { collaborators, lastRevisionNumber, lastRevisionAt, lastRevisionVersion, lastSavedBy, ...stored } = await storage.documents.load(id);
    assert.deepEqual(stored, doc);
  });

  test(label + ': creating a document for an unknown owner is a storage error (foreign key)', async () => {
    const { storage } = await make();
    await assert.rejects(
      storage.documents.create({ id: crypto.randomUUID(), title: 'T', ownerId: crypto.randomUUID(), now: new Date() }),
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

  test(label + ': P4 load matches ids without regard to case and returns them in lower case (uuid columns)', async () => {
    const { storage } = await make();
    const owner = await newUser(storage);
    const id = await newDoc(storage, owner);
    const state = await storage.documents.load(id.toUpperCase());
    assert.equal(state.id, id);
    assert.equal(state.ownerId, owner);
  });

  test(label + ': P4 two concurrent saves with the same expected version: exactly one wins (moved from updateWhere, 4c)', async () => {
    const { storage } = await make();
    const owner = await newUser(storage);
    const id = await newDoc(storage, owner);
    const results = await Promise.all(
      ['x', 'y', 'z'].map((content) => storage.documents.saveContent({ id, expectedVersion: 1, content, savedBy: owner, now: T(1), revisions: [] }))
    );
    const winners = results.filter(Boolean);
    assert.equal(winners.length, 1);
    const state = await storage.documents.load(id);
    assert.deepEqual([state.version, state.content], [2, winners[0].content]);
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

  test(label + ': P4 levelsFor: the current level of many (document, user) pairs in one call (4d point 3)', async () => {
    const { storage } = await make();
    const [owner, editor, viewer, stranger] = await Promise.all([newUser(storage), newUser(storage), newUser(storage), newUser(storage)]);
    const id = await newDoc(storage, owner);
    const gone = await newDoc(storage, owner);
    await storage.documents.changeAccess(id, () => ({ grant: { userId: editor, level: 'editor', grantedAt: T(1) } }));
    await storage.documents.changeAccess(id, () => ({ grant: { userId: viewer, level: 'viewer', grantedAt: T(1) } }));
    await storage.documents.delete(gone);
    const pairs = [[id, owner], [id, editor], [id, viewer], [id, stranger], [gone, owner]].map(([docId, userId]) => ({ docId, userId }));
    const rows = await storage.documents.levelsFor(pairs);
    assert.deepEqual(
      rows.map((r) => r.level),
      ['owner', 'editor', 'viewer', null, null]
    );
    assert.deepEqual(rows.map((r) => [r.docId, r.userId]), pairs.map((p) => [p.docId, p.userId]), 'one row per pair, in order');
    assert.deepEqual(await storage.documents.levelsFor([]), []);
    const upper = await storage.documents.levelsFor([{ docId: id.toUpperCase(), userId: editor }]);
    assert.equal(upper[0].level, 'editor', 'ids are matched without regard to case');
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

  // ----- 2f-2 (P2-F1, P2-F3): ydoc, generation, compact, loadCollab (additive) -----

  const allBytes = (n) => Buffer.from(Array.from({ length: n }, (_, i) => i % 256));

  test(label + ': 2f ydoc: a legacy row has no ydoc and generation 0; load never returns either', async () => {
    const { storage } = await make();
    const id = await newDoc(storage, await newUser(storage));
    assert.deepEqual(await storage.documents.loadCollab(id), { unchanged: false, content: '', ydoc: null, version: 1, generation: 0 });
    const state = await storage.documents.load(id);
    assert.equal('ydoc' in state || 'generation' in state, false);
    assert.equal(await storage.documents.loadCollab(crypto.randomUUID()), null);
  });

  test(label + ': 2f saveContent with a ydoc: stored byte for byte, generation checked, nothing written on a mismatch', async () => {
    const { storage } = await make();
    const owner = await newUser(storage);
    const id = await newDoc(storage, owner);
    const bytes = allBytes(300);
    const saved = await storage.documents.saveContent({ id, expectedVersion: 1, content: 'abc', savedBy: owner, now: T(5), revisions: [], ydoc: bytes, expectedGeneration: 0 });
    assert.deepEqual([saved.version, saved.generation, saved.content], [2, 0, 'abc']);
    const got = await storage.documents.loadCollab(id);
    assert.deepEqual([got.unchanged, got.content, got.version, got.generation], [false, 'abc', 2, 0]);
    assert.ok(Buffer.isBuffer(got.ydoc) && got.ydoc.equals(bytes));
    const rev = revision({ content: 'abc', savedBy: owner, docVersion: 3, createdAt: T(9) });
    assert.equal(await storage.documents.saveContent({ id, expectedVersion: 2, content: 'zzz', savedBy: owner, now: T(6), revisions: [rev], ydoc: allBytes(5), expectedGeneration: 7 }), null);
    assert.equal(await storage.documents.saveContent({ id, expectedVersion: 1, content: 'zzz', savedBy: owner, now: T(6), revisions: [], ydoc: allBytes(5), expectedGeneration: 0 }), null);
    assert.deepEqual(await storage.revisions.list(id), [], 'no revision is written on a mismatch');
    const after = await storage.documents.loadCollab(id);
    assert.deepEqual([after.content, after.version, after.ydoc.length], ['abc', 2, 300]);
    await assert.rejects(storage.documents.saveContent({ id, expectedVersion: 2, content: 'q', savedBy: owner, now: T(7), revisions: [], ydoc: bytes }), TypeError);
  });

  test(label + ': 2f saveContent without a ydoc clears it and leaves the generation', async () => {
    const { storage } = await make();
    const owner = await newUser(storage);
    const id = await newDoc(storage, owner);
    await storage.documents.saveContent({ id, expectedVersion: 1, content: 'a', savedBy: owner, now: T(1), revisions: [], ydoc: allBytes(10), expectedGeneration: 0 });
    const saved = await storage.documents.saveContent({ id, expectedVersion: 2, content: 'b', savedBy: owner, now: T(2), revisions: [] });
    assert.equal('generation' in saved, false);
    assert.deepEqual(await storage.documents.loadCollab(id), { unchanged: false, content: 'b', ydoc: null, version: 3, generation: 0 });
  });

  test(label + ': 2f compact: one compare-and-set on version and generation; content, time and saver stay; works on a NULL ydoc', async () => {
    const { storage } = await make();
    const owner = await newUser(storage);
    const editor = await newUser(storage);
    const id = await newDoc(storage, owner, T(1000));
    await storage.documents.saveContent({ id, expectedVersion: 1, content: 'text', savedBy: editor, now: T(2000), revisions: [] });
    const before = await storage.documents.load(id);
    assert.equal(await storage.documents.compact({ id, expectedVersion: 1, expectedGeneration: 0, ydoc: allBytes(4) }), null, 'stale version');
    assert.equal(await storage.documents.compact({ id, expectedVersion: 2, expectedGeneration: 1, ydoc: allBytes(4) }), null, 'stale generation');
    assert.equal(await storage.documents.compact({ id: crypto.randomUUID(), expectedVersion: 2, expectedGeneration: 0, ydoc: allBytes(4) }), null, 'no such document');
    assert.deepEqual(await storage.documents.compact({ id, expectedVersion: 2, expectedGeneration: 0, ydoc: allBytes(4) }), { version: 2, generation: 1 });
    const state = await storage.documents.load(id);
    assert.deepEqual([state.content, state.updatedAt.getTime(), state.lastSavedBy], [before.content, before.updatedAt.getTime(), before.lastSavedBy]);
    const got = await storage.documents.loadCollab(id);
    assert.deepEqual([got.version, got.generation, got.ydoc.equals(allBytes(4))], [2, 1, true]);
    assert.equal(await storage.documents.compact({ id, expectedVersion: 2, expectedGeneration: 0, ydoc: allBytes(4) }), null, 'the winner moved the generation');
  });

  test(label + ': 2f loadCollab with known values reads neither content nor ydoc when nothing changed', async () => {
    const { storage } = await make();
    const owner = await newUser(storage);
    const id = await newDoc(storage, owner);
    await storage.documents.saveContent({ id, expectedVersion: 1, content: 'big', savedBy: owner, now: T(1), revisions: [], ydoc: allBytes(1000), expectedGeneration: 0 });
    assert.deepEqual(await storage.documents.loadCollab(id, { version: 2, generation: 0 }), { unchanged: true, version: 2, generation: 0 });
    const stale = await storage.documents.loadCollab(id, { version: 1, generation: 0 });
    assert.deepEqual([stale.unchanged, stale.content, stale.ydoc.length, stale.version], [false, 'big', 1000, 2]);
    assert.equal((await storage.documents.loadCollab(id, { version: 2, generation: 5 })).unchanged, false);
    assert.equal(await storage.documents.loadCollab(crypto.randomUUID(), { version: 2, generation: 0 }), null);
  });
};
