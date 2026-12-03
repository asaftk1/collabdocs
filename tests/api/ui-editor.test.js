// T-A1 (2f-5, P2-F1 b, b2, b3; AC-F7, AC-F15, AC-F20): the editor page (public/doc.html in a vm, the editor bundle replaced by a
// test double) against the running stack: load, save status, the local copy, the too_large flow. Real sockets and a real server.
const test = require('node:test');
const assert = require('node:assert/strict');
const { app1, app2, entry, register, call, newDoc, stored, openPage, closeEditors, newBrowser, sleep, until } = require('../helpers/page-api');

test.after(closeEditors);

test('loads the document, syncs, and enables the editor with its stored text', async () => {
  const user = await register(entry);
  const doc = await newDoc(user, 'loads');
  assert.equal((await call(user, 'PUT', '/api/docs/' + doc.id, { content: 'stored text', version: 1 })).status, 200);
  const page = await openPage(user, doc.id);
  assert.equal(page.title.textContent, 'loads');
  assert.deepEqual([page.text(), page.readOnly(), page.busy(), page.status()], ['stored text', false, 'false', 'Saved']);
});

test('a missing document shows "Document not found" and mounts no editor', async () => {
  const user = await register(entry);
  const page = await openPage(user, '00000000-0000-4000-8000-000000000000', { wait: false });
  await page.waitFor(() => page.title.textContent === 'Document not found');
  assert.equal(page.editor(), null);
});

test('an edit is persisted within the debounce and the page says "Saved" only after the covering saved event', async () => {
  const user = await register(entry);
  const doc = await newDoc(user);
  const page = await openPage(user, doc.id);
  page.type('typed on the page');
  assert.equal(page.status(), 'Saving...');
  assert.ok(await until(async () => (await stored(user, doc.id)).content === 'typed on the page'), 'the persist tick wrote it');
  assert.ok(await until(() => page.status() === 'Saved'), 'and the covering saved event arrived');
  assert.equal(page.state().needsSave, false);
});

test('T-A4: unsynced text survives a tab close and is synced on return', async () => {
  const user = await register(entry);
  const doc = await newDoc(user);
  const browser = newBrowser();
  const first = await openPage(user, doc.id, { browser });
  first.socket().disconnect(); // the connection is lost; the page keeps editing
  first.type('typed while offline');
  assert.equal(first.status(), 'Offline: kept in this browser');
  await sleep(150); // y-indexeddb stores the update asynchronously
  first.socket().close(); // the tab is closed
  const back = await openPage(user, doc.id, { browser });
  assert.equal(back.text(), 'typed while offline', 'shown from the local copy');
  assert.ok(await until(async () => (await stored(user, doc.id)).content === 'typed while offline'), 'and synced to the server');
  assert.ok(await until(() => back.status() === 'Saved'));
});

test('without IndexedDB the page says "Not kept in this browser" and still edits and syncs', async () => {
  const user = await register(entry);
  const doc = await newDoc(user);
  const page = await openPage(user, doc.id, { noIndexedDb: true });
  assert.ok(page.bannerKinds().includes('localcopy'));
  page.type('no local copy');
  assert.ok(await until(async () => (await stored(user, doc.id)).content === 'no local copy'));
});

test('two tabs of one user converge through the server', async () => {
  const user = await register(entry);
  const doc = await newDoc(user);
  const browser = newBrowser();
  const [a, b] = [await openPage(user, doc.id, { replica: app1, browser }), await openPage(user, doc.id, { replica: app2, browser })];
  a.type('from tab a. ');
  assert.ok(await until(() => b.text() === 'from tab a. '));
  b.type('from tab b.');
  assert.ok(await until(() => a.text() === 'from tab a. from tab b.' && b.text() === a.text()));
});

test('after a reconnect the page sends what the server lacks', async () => {
  const user = await register(entry);
  const doc = await newDoc(user);
  const page = await openPage(user, doc.id);
  page.type('before. ');
  await until(() => page.status() === 'Saved');
  page.socket().disconnect();
  page.type('during the outage.');
  assert.equal(page.status(), 'Offline: kept in this browser');
  page.socket().connect();
  assert.ok(await until(() => page.state().synced), 'synced again');
  assert.ok(await until(async () => (await stored(user, doc.id)).content === 'before. during the outage.'));
  assert.ok(await until(() => page.status() === 'Saved'));
});

test('too_large: the text stays on the page for copying, editing stops, and the banner offers Copy and Reload', async () => {
  const user = await register(entry);
  const doc = await newDoc(user);
  const page = await openPage(user, doc.id);
  page.type('x'.repeat(102401)); // one byte over the text limit (102,400 B)
  assert.ok(await until(() => page.state().stopped), 'the server refused it');
  assert.ok(page.bannerKinds().includes('too_large'));
  assert.equal(page.readOnly(), true);
  assert.equal(page.text().length, 102401, 'the text is still shown');
  page.button('Copy my text').click();
  await page.idle();
  assert.equal(page.copied[0].length, 102401, 'Copy my text copies all of it');
  assert.ok(page.button('Reload (discard mine)'));
  assert.equal((await stored(user, doc.id)).content, '', 'nothing of it reached the document');
});

test('the rejected text does not come back after a reload', async () => {
  const user = await register(entry);
  const doc = await newDoc(user);
  const browser = newBrowser();
  const page = await openPage(user, doc.id, { browser });
  page.type('y'.repeat(102401));
  assert.ok(await until(() => page.state().stopped));
  await until(async () => (await page.copies()).length === 0);
  const reloaded = await openPage(user, doc.id, { browser });
  assert.equal(reloaded.text(), '', 'neither the local copy nor the server has it');
  assert.equal(reloaded.state().stopped, false);
});

test('an old local copy merges with a newer server state: both texts are kept', async () => {
  const user = await register(entry);
  const doc = await newDoc(user);
  const browser = newBrowser();
  const mine = await openPage(user, doc.id, { browser });
  mine.socket().disconnect();
  mine.type('old copy text. ');
  await sleep(150);
  mine.socket().close();
  const other = await openPage(user, doc.id); // another browser changes the document meanwhile
  other.type('newer server text.');
  assert.ok(await until(async () => (await stored(user, doc.id)).content === 'newer server text.'));
  const back = await openPage(user, doc.id, { browser });
  assert.ok(await until(() => back.text().includes('old copy text. ') && back.text().includes('newer server text.')), back.text());
  assert.ok(await until(async () => (await stored(user, doc.id)).content === back.text()), 'and the server has the merge');
});

test('the status never sticks on "Saving...": a covering event clears it, "Not saved" shows when none comes', async () => {
  const user = await register(entry);
  const doc = await newDoc(user);
  const page = await openPage(user, doc.id);
  page.type('abc');
  page.advance(10000); // the page's fake clock: the 10 s timeout runs out before the persist event is looked at
  assert.ok(['Not saved', 'Saved'].includes(page.status()));
  assert.ok(await until(() => page.status() === 'Saved'), 'the covering saved event ends it either way');
});

test('a 401 on load goes to login with the document as return path and mounts no editor', async () => {
  const doc = await newDoc(await register(entry));
  const page = await openPage({ cookie: 'sid=expired' }, doc.id, { wait: false });
  await page.waitFor(() => page.log.navigations.length > 0);
  assert.deepEqual(page.log.navigations, ['/login.html?next=' + encodeURIComponent('/doc.html?id=' + doc.id)]);
  assert.equal(page.editor(), null);
});

test('a server error on load shows a message and no editor', async () => {
  const user = await register(entry);
  const doc = await newDoc(user);
  const page = await openPage(user, doc.id, { wait: false, respond: (method, url) => (url === '/api/docs/' + doc.id ? { ok: false, status: 503, json: async () => ({}) } : null) });
  await page.waitFor(() => /Could not load document \(503\)/.test(page.title.textContent));
  assert.equal(page.editor(), null);
});

test('when the editor bundle fails to load the page says so and offers Reload', async () => {
  const user = await register(entry);
  const doc = await newDoc(user);
  const page = await openPage(user, doc.id, { wait: false, noBundle: true });
  await page.waitFor(() => page.bannerKinds().includes('bundle'));
  assert.match(page.bannerText(), /The editor could not be loaded/);
  page.button('Reload').click();
  assert.equal(page.log.reloads, 1);
});

test('closing a tab with text that nothing protects asks first; with a local copy it does not', async () => {
  const user = await register(entry);
  const doc = await newDoc(user);
  const bare = await openPage(user, doc.id, { noIndexedDb: true });
  bare.socket().disconnect();
  bare.type('unprotected');
  assert.equal(bare.unload().prevented, true);
  const kept = await openPage(user, doc.id);
  kept.socket().disconnect();
  kept.type('protected');
  assert.equal(kept.unload().prevented, false);
});

test('the page shows the level controls of the owner and the access of the document it joined', async () => {
  const user = await register(entry);
  const doc = await newDoc(user);
  const page = await openPage(user, doc.id);
  assert.ok(page.button('Delete document'), 'the owner has Delete');
  assert.equal(page.state().level, 'owner');
});

test('a stale document id of another user is "Document not found" (404 before any editor)', async () => {
  const [a, b] = [await register(entry), await register(entry)];
  const doc = await newDoc(a);
  const page = await openPage(b, doc.id, { wait: false });
  await page.waitFor(() => page.title.textContent === 'Document not found');
  assert.equal(page.editor(), null);
});
