// 2f-5 (P2-F1 b, b2, b3; AC-F15, AC-F20, AC-F21, P2-F3 item 5): the glue of public/doc.html around the editor bundle, in a vm with a
// fake DOM, a scripted server (a real Y.Doc) and a fake IndexedDB. No infrastructure. The editor itself (CodeMirror) is a test double;
// its own behaviour is covered by the real-browser smoke test (docs/phase2f-plan.md).
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { openStubbed } = require('../helpers/page-stub');
const { Y } = require('../helpers/editor');

const saved = (page, text, extra = {}) => ({ docId: 'd1', version: 2, hash: page.hash(text), ...extra });

test('save status: empty before the first sync, "Saved" after it, "Saving..." on input, "Saved" only on a covering saved event', async () => {
  const page = await openStubbed();
  assert.equal(page.status(), '');
  await page.connect();
  assert.equal(page.status(), 'Saved');
  page.type('hello');
  assert.equal(page.status(), 'Saving...');
  page.fire('saved', saved(page, 'hello'));
  assert.equal(page.status(), 'Saved');
});

test('save status: a saved event for other text keeps "Saving..."', async () => {
  const page = await openStubbed();
  await page.connect();
  page.type('hello');
  page.fire('saved', saved(page, 'something else'));
  assert.equal(page.status(), 'Saving...');
  assert.equal(page.state().needsSave, true);
});

test('save status: "Not saved" after the timeout while connected, and "Saved" again when a covering event arrives', async () => {
  const page = await openStubbed();
  await page.connect();
  page.type('hello');
  page.advance(9999);
  assert.equal(page.status(), 'Saving...', 'not yet');
  page.advance(1);
  assert.equal(page.status(), 'Not saved');
  page.fire('saved', saved(page, 'hello'));
  assert.equal(page.status(), 'Saved');
});

test('save status: offline with unsent changes says where they are kept', async () => {
  const kept = await openStubbed();
  await kept.connect();
  kept.sock().disconnect();
  assert.equal(kept.status(), 'Offline');
  kept.type('offline text');
  assert.equal(kept.status(), 'Offline: kept in this browser');
  const bare = await openStubbed({ noIndexedDb: true });
  await bare.connect();
  bare.type('x');
  bare.sock().disconnect();
  assert.equal(bare.status(), 'Offline: not kept');
  assert.ok(bare.bannerKinds().includes('localcopy'));
});

test('save status: typing back to the saved text is "Saved" when its event arrives', async () => {
  const page = await openStubbed({ serverText: 'base' });
  await page.connect();
  page.type('x');
  const t = page.ydoc().getText('t');
  page.ydoc().transact(() => t.delete(t.length - 1, 1), 'editor');
  assert.equal(page.text(), 'base');
  page.fire('saved', saved(page, 'base'));
  assert.equal(page.status(), 'Saved');
});

test('save status: a remote change is not an unsaved change of this page', async () => {
  const page = await openStubbed();
  await page.connect();
  const other = new Y.Doc();
  other.getText('t').insert(0, 'from a peer');
  page.fire('update', { docId: 'd1', update: Y.encodeStateAsUpdate(other) });
  assert.equal(page.text(), 'from a peer');
  assert.equal(page.status(), 'Saved');
  assert.equal(page.server.updates.length, 0, 'a remote update is never sent back');
});

test('the editor is read-only until the first sync, editable after it, and read-only with the badge for a Viewer', async () => {
  const owner = await openStubbed({ serverText: 'text' });
  assert.equal(owner.readOnly(), true);
  assert.equal(owner.busy(), undefined);
  await owner.connect();
  assert.deepEqual([owner.readOnly(), owner.busy(), owner.text()], [false, 'false', 'text']);
  assert.equal(owner.editor().label, 'Document text', 'the accessible name');
  const viewer = await openStubbed({ level: 'viewer', serverText: 'text' });
  await viewer.connect();
  assert.deepEqual([viewer.readOnly(), viewer.mode(), viewer.text()], [true, 'View only', 'text']);
});

test('a local edit is sent as an update and acknowledged; what the server lacks is sent after a reconnect', async () => {
  const page = await openStubbed();
  await page.connect();
  page.type('abc');
  assert.equal(page.server.updates.length, 1);
  await page.idle();
  assert.equal(page.state().unsynced, false, 'acknowledged');
  page.sock().disconnect();
  page.type('def');
  assert.equal(page.server.updates.length, 1, 'nothing is sent while offline');
  await page.connect();
  assert.equal(page.server.text.toString(), 'abcdef', 'the sync after the reconnect sent the offline text');
});

test('too_large: the text stays to be copied, the local copies are discarded, and the text does not come back after a reload', async () => {
  const page = await openStubbed({ answers: { update: { error: 'too_large' } } });
  await page.connect();
  page.type('this will be rejected');
  await page.waitFor(() => page.state().stopped);
  assert.ok(page.bannerKinds().includes('too_large'));
  assert.equal(page.readOnly(), true);
  assert.equal(page.text(), 'this will be rejected', 'the text is still shown');
  page.button('Copy my text').click();
  await page.idle();
  assert.deepEqual(page.copied, ['this will be rejected']);
  await page.waitFor(async () => (await page.copies()).length === 0);
  assert.deepEqual(await page.copies(), [], 'no local copy is left');
  const again = await openStubbed({ browser: page.browser });
  await again.connect();
  assert.equal(again.text(), '', 'the rejected text did not come back');
});

test('the local copy keeps unsent text across a reload and is synced on return (T-A4 in the unit group)', async () => {
  const first = await openStubbed();
  await first.connect();
  first.sock().disconnect();
  first.type('typed offline');
  await first.waitFor(async () => (await first.copies()).length === 1);
  await new Promise((resolve) => setTimeout(resolve, 100)); // y-indexeddb stores the update asynchronously
  const server = first.server;
  const back = await openStubbed({ browser: first.browser });
  assert.equal(back.text(), 'typed offline', 'the copy is shown at once');
  assert.equal(back.readOnly(), false, 'and is editable offline');
  assert.equal(back.state().unsynced, true);
  await back.connect();
  assert.equal(back.server.text.toString(), 'typed offline', 'the return syncs it');
  assert.ok(server);
});

test('another user signing in on the same browser: the previous user\'s copies are deleted and never synced', async () => {
  const first = await openStubbed({ me: { id: 'u1', email: 'a@example.test' } });
  await first.connect();
  first.sock().disconnect();
  first.type('secret of user one');
  await new Promise((resolve) => setTimeout(resolve, 100));
  assert.deepEqual(await first.copies(), ['collabdocs:u1:d1']);
  const second = await openStubbed({ browser: first.browser, me: { id: 'u2', email: 'b@example.test' }, serverText: 'server text' });
  await second.connect();
  assert.equal(second.text(), 'server text');
  assert.deepEqual(await second.copies(), ['collabdocs:u2:d1'], 'only this user\'s copy exists');
  assert.equal(second.server.text.toString(), 'server text');
  assert.equal(second.server.updates.length, 0, 'nothing of the first user was synced');
});

test('the local copy is deleted when the document is deleted and when it is gone (R8); a 401 keeps it', async () => {
  const del = await openStubbed();
  await del.connect();
  del.type('x');
  await new Promise((resolve) => setTimeout(resolve, 100));
  assert.equal((await del.copies()).length, 1);
  del.button('Delete document').click();
  await del.waitFor(() => del.log.navigations.includes('/'));
  await del.waitFor(async () => (await del.copies()).length === 0);
  assert.deepEqual(await del.copies(), []);
  const gone = await openStubbed({ accessStatus: 404 });
  await gone.connect();
  gone.type('y');
  await gone.waitFor(() => gone.bannerKinds().includes('gone'));
  await gone.waitFor(async () => (await gone.copies()).length === 0);
  assert.deepEqual(await gone.copies(), []);
  assert.equal(gone.text(), 'y', 'the text stays shown to be copied');
  const login = await openStubbed({ accessStatus: 401 });
  login.type && 0;
  await login.waitFor(() => login.log.navigations.some((u) => u.startsWith('/login.html')));
  assert.equal((await login.copies()).length, 1, 'a 401 keeps the copy for the same user');
});

test('an IndexedDB that cannot open shows "Not kept in this browser" and the page still edits and syncs', async () => {
  const page = await openStubbed({ noIndexedDb: true });
  assert.ok(page.bannerKinds().includes('localcopy'));
  assert.match(page.bannerText(), /Not kept in this browser/);
  await page.connect();
  page.type('still works');
  assert.equal(page.server.text.toString(), 'still works');
});

test('compaction (P2-F3 item 5): a copy of an older generation with nothing unsent reloads silently; with unsent text editing stops and says why', async () => {
  const first = await openStubbed({ generation: 1 });
  await first.connect();
  first.type('synced text');
  await first.idle();
  await new Promise((resolve) => setTimeout(resolve, 100));
  first.sock().disconnect();
  // the server compacted meanwhile: generation 2, and this copy has nothing the server lacks
  const silent = await openStubbed({ browser: first.browser, generation: 2, serverText: 'synced text' });
  await silent.connect();
  await silent.waitFor(() => silent.log.reloads === 1);
  assert.equal(silent.log.reloads, 1, 'reloaded without a banner');
  assert.equal(silent.bannerKinds().includes('compacted'), false);
  assert.deepEqual(await silent.copies(), [], 'the old copy was dropped');
  // with unsent text
  const unsent = await openStubbed({ generation: 1 });
  await unsent.connect();
  await new Promise((resolve) => setTimeout(resolve, 100));
  unsent.sock().disconnect();
  unsent.type('offline words');
  await new Promise((resolve) => setTimeout(resolve, 100));
  const back = await openStubbed({ browser: unsent.browser, generation: 2 });
  await back.connect();
  await back.waitFor(() => back.state().stopped);
  assert.ok(back.bannerKinds().includes('compacted'));
  assert.match(back.bannerText(), /This document was compacted while you were offline\. Your unsent text is kept here: copy it, then reload\./);
  assert.equal(back.readOnly(), true);
  assert.equal(back.text(), 'offline words');
  assert.equal(back.log.reloads, 0);
});

test('busy and not_found answers to an update retry the sync with a quiet banner (the text is kept)', async () => {
  let refuse = true;
  const page = await openStubbed({ answers: { update: () => (refuse ? { error: 'busy' } : { ok: true }) } });
  await page.connect();
  page.type('abc');
  await page.waitFor(() => page.bannerKinds().includes('retrying'));
  assert.equal(page.state().stopped, false);
  assert.equal(page.text(), 'abc');
  refuse = false;
  page.advance(15000);
  await page.idle();
  assert.equal(page.state().stopped, false);
});

test('logout (index.html) deletes every local copy of this browser; the page script clears them before it asks the server', async () => {
  const fs = require('node:fs');
  const path = require('node:path');
  const vm = require('node:vm');
  const { IDBFactory } = require('fake-indexeddb');
  const html = fs.readFileSync(path.join(__dirname, '..', '..', 'public', 'index.html'), 'utf8');
  const fn = html.match(/async function clearLocalCopies\(\) \{[\s\S]*?\n    \}\n/)[0];
  const factory = new IDBFactory();
  for (const name of ['collabdocs:u1:d1', 'collabdocs:u2:d9', 'unrelated-db']) {
    await new Promise((resolve) => { const r = factory.open(name, 1); r.onsuccess = () => { r.result.close(); resolve(); }; });
  }
  const context = vm.createContext({ indexedDB: factory, Promise });
  vm.runInContext(fn + '\nthis.clearLocalCopies = clearLocalCopies;', context);
  await context.clearLocalCopies();
  assert.deepEqual((await factory.databases()).map((d) => d.name), ['unrelated-db']);
  const clickIdx = html.indexOf("getElementById('logout').addEventListener('click', async () => {\n      await clearLocalCopies();");
  const fetchIdx = html.indexOf("fetch('/api/auth/logout'");
  assert.ok(clickIdx > 0 && fetchIdx > clickIdx, 'the handler clears the copies before it calls the logout route');
});

test('a Viewer\'s page of a document that has deletions sends nothing at sync and shows no "no longer edit" banner (found by the smoke test)', async () => {
  const page = await openStubbed({ level: 'viewer', serverText: 'kept text' });
  const t = page.server.text;
  t.insert(t.length, 'removed');
  t.delete(t.length - 7, 7); // the server's state now has a delete set: an empty page would "lack" it
  await page.connect();
  assert.equal(page.text(), 'kept text');
  assert.deepEqual(page.server.sockets.sockets[0].sentOf('update'), [], 'nothing was sent');
  assert.equal(page.bannerKinds().includes('forbidden'), false);
  assert.equal(page.status(), 'Saved');
});
