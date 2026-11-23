// P5-D1 U14-U15 (5d): JoinDocument decides who may join and with which edit right, and throws what the join
// handler maps (P5-D3); CheckLiveAccess re-checks this replica's joined connections with ONE level lookup and
// disconnects stale ones, returning the count (P5-D1 amendment D2a); a failed lookup disconnects nobody.
// In-memory repositories (NFR3).
const { test } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const docs = require('../../src/application/documents');
const sharing = require('../../src/application/sharing');
const uc = require('../../src/application/realtime');
const { setup, assertPlain, rejectsWith } = require('../helpers/application');

const sha256 = (text) => crypto.createHash('sha256').update(text).digest('hex');

async function withMembers() {
  const s = await setup();
  const [owner, editor, viewer, stranger] = [await s.user(), await s.user(), await s.user(), await s.user()];
  const doc = await docs.createDocument(s.deps)({ userId: owner.id, title: 'doc' });
  for (const [u, level] of [[editor, 'editor'], [viewer, 'viewer']]) {
    await sharing.shareDocument(s.deps)({ userId: owner.id, docId: doc.id, email: u.email, level });
  }
  const tokens = {};
  for (const u of [owner, editor, viewer, stranger]) {
    tokens[u.id] = sha256(u.id);
    await s.storage.sessions.create({ tokenHash: tokens[u.id], userId: u.id, maxAgeSeconds: 3600, workosSessionId: null });
  }
  return { ...s, owner, editor, viewer, stranger, doc, tokens };
}

test('U14 JoinDocument: plain { canEdit } per level (owner and Editor true, Viewer false)', async () => {
  const s = await withMembers();
  const join = uc.joinDocument(s.deps);
  const out = [];
  for (const u of [s.owner, s.editor, s.viewer]) out.push(await join({ tokenHash: s.tokens[u.id], docId: s.doc.id }));
  out.forEach(assertPlain);
  assert.deepEqual(out, [{ canEdit: true }, { canEdit: true }, { canEdit: false }]);
});

test('U14 throws: not_found (no live session, no document), not_member (stranger), invalid_stored_state; storage errors pass through', async () => {
  const s = await withMembers();
  const join = (deps, tokenHash, docId = s.doc.id) => uc.joinDocument(deps)({ tokenHash, docId });
  await rejectsWith(join(s.deps, sha256('nobody')), 'ApplicationError', 'not_found');
  await rejectsWith(join(s.deps, s.tokens[s.owner.id], crypto.randomUUID()), 'ApplicationError', 'not_found');
  await rejectsWith(join(s.deps, s.tokens[s.stranger.id]), 'DomainError', 'not_member');
  const broken = { ...s.deps, documents: { ...s.storage.documents, load: async (id) => ({ ...(await s.storage.documents.load(id)), title: ' padded' }) } };
  await rejectsWith(join(broken, s.tokens[s.owner.id]), 'DomainError', 'invalid_stored_state');
  const failure = new Error('db down');
  const down = { ...s.deps, sessions: { ...s.storage.sessions, findLive: async () => { throw failure; } } };
  await assert.rejects(join(down, s.tokens[s.owner.id]), (err) => err === failure);
});

// A connection as the gateway lists it: { id, tokenHash, userId, docs: [{ docId, canEdit }] }.
function checker(s, overrides = {}) {
  const disconnected = [];
  let lookups = 0;
  const documents = { ...s.storage.documents, levelsFor: async (pairs) => { lookups++; return s.storage.documents.levelsFor(pairs); }, ...overrides };
  const check = uc.checkLiveAccess({ documents, realtime: { disconnectLocal: (ids) => disconnected.push(...ids) } });
  return { check, disconnected, lookups: () => lookups };
}
const conn = (id, user, docId, canEdit) => ({ id, tokenHash: 'h' + id, userId: user.id, docs: [{ docId, canEdit }] });

test('U15 CheckLiveAccess: one lookup; disconnects a removed member and a changed edit right; returns the count', async () => {
  const s = await withMembers();
  const connections = [
    conn('c1', s.owner, s.doc.id, true),
    conn('c2', s.editor, s.doc.id, true), // will be lowered to Viewer
    conn('c3', s.viewer, s.doc.id, false), // will be removed
    conn('c4', s.viewer, s.doc.id, true) // stored right differs from the current one already
  ];
  await sharing.shareDocument(s.deps)({ userId: s.owner.id, docId: s.doc.id, email: s.editor.email, level: 'viewer' });
  s.realtime.disconnectedFromDoc.length = 0;
  const { check, disconnected, lookups } = checker(s);
  assert.deepEqual(await check({ connections }), { disconnected: 2 });
  assert.deepEqual(disconnected, ['c2', 'c4']);
  assert.equal(lookups(), 1);
  await sharing.removeCollaborator(s.deps)({ userId: s.owner.id, docId: s.doc.id, targetUserId: s.viewer.id });
  const again = checker(s);
  assert.deepEqual(await again.check({ connections: [connections[0], connections[2]] }), { disconnected: 1 });
  assert.deepEqual(again.disconnected, ['c3']);
});

test('U15: a failed lookup throws and disconnects nobody; no joined documents means no lookup', async () => {
  const s = await withMembers();
  const failure = new Error('lost the connection');
  const { check, disconnected } = checker(s, { levelsFor: async () => { throw failure; } });
  await assert.rejects(check({ connections: [conn('c1', s.stranger, s.doc.id, true)] }), (err) => err === failure);
  assert.deepEqual(disconnected, []);
  const idle = checker(s);
  assert.deepEqual(await idle.check({ connections: [{ id: 'c9', tokenHash: 'h', userId: s.owner.id, docs: [] }] }), { disconnected: 0 });
  assert.equal(idle.lookups(), 0);
});

test('U15 matches levels by position, never by the spelling of the returned id (5d review 6)', async () => {
  const s = await withMembers();
  const { check, disconnected } = checker(s, {
    levelsFor: async (pairs) => (await s.storage.documents.levelsFor(pairs)).map((r) => ({ ...r, docId: String(r.docId).toUpperCase() }))
  });
  assert.deepEqual(await check({ connections: [conn('c1', s.owner, s.doc.id, true), conn('c2', s.viewer, s.doc.id, true)] }), { disconnected: 1 });
  assert.deepEqual(disconnected, ['c2']);
});
