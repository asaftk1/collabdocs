// The editor page (public/doc.html) against the real API: PUT shape, one PUT in flight, the 409 banner,
// copy/reload, draft backup and restore, two tabs, and the leave-page behavior.
// The page script runs in a fake DOM (see tests/helpers/editor.js); a real browser is checked manually.
const test = require('node:test');
const assert = require('node:assert/strict');
const { client } = require('../helpers/http');
const { openEditor, memoryStorage, brokenStorage } = require('../helpers/editor');

async function newDoc(content) {
  const created = (await client.post('/api/docs', { title: 'ui test' })).body;
  if (content === undefined) {
    return created;
  }
  const saved = await client.put('/api/docs/' + created.id, { content, version: created.version });
  assert.equal(saved.status, 200);
  return saved.body;
}

const serverDoc = async (id) => (await client.get('/api/docs/' + id)).body;

test('loads the document and enables the editor', async () => {
  const doc = await newDoc('hello');
  const ed = await openEditor(doc.id);
  assert.equal(ed.title.textContent, 'ui test');
  assert.equal(ed.content.value, 'hello');
  assert.equal(ed.content.disabled, false);
  assert.equal(ed.bannerText(), '', 'no banner on a clean load');
});

test('a missing document shows "Document not found"', async () => {
  const ed = await openEditor('00000000-0000-4000-8000-000000000000');
  assert.equal(ed.title.textContent, 'Document not found');
  assert.equal(ed.content.disabled, true);
});

test('autosave sends {content, version}, adopts the new version, and clears the draft', async () => {
  const doc = await newDoc('hello');
  const ed = await openEditor(doc.id);
  ed.type('hello world');
  ed.advance(999);
  await ed.idle();
  assert.equal(ed.puts().length, 0, 'nothing is sent before the 1 s debounce');
  ed.advance(1);
  await ed.idle();
  assert.equal(ed.puts().length, 1);
  assert.deepEqual(ed.puts()[0].body, { content: 'hello world', version: doc.version });
  assert.equal(ed.puts()[0].keepalive, false);
  const stored = await serverDoc(doc.id);
  assert.equal(stored.content, 'hello world');
  assert.equal(stored.version, doc.version + 1);
  assert.equal(ed.draft(), null, 'the draft is removed after a 200');
  // the next save uses the version returned by the previous one
  ed.type('hello world again');
  ed.advance(1000);
  await ed.idle();
  assert.equal(ed.puts()[1].body.version, doc.version + 1);
  assert.equal((await serverDoc(doc.id)).content, 'hello world again');
});

test('at most one PUT is in flight: the next autosave waits and uses the new version', async () => {
  const doc = await newDoc('start');
  const ed = await openEditor(doc.id);
  ed.holdPuts();
  ed.type('first');
  ed.advance(1000); // PUT 1 starts and stays in flight
  ed.type('second');
  ed.advance(1000); // a second autosave is due, but PUT 1 has not been answered yet
  ed.advance(5000);
  assert.equal(ed.puts().length, 1, 'no second PUT while the first is in flight');
  ed.releasePuts();
  await ed.idle();
  assert.equal(ed.puts().length, 2);
  assert.deepEqual(ed.puts()[0].body, { content: 'first', version: doc.version });
  assert.deepEqual(ed.puts()[1].body, { content: 'second', version: doc.version + 1 }, 'PUT 2 uses the version from the answer to PUT 1');
  const stored = await serverDoc(doc.id);
  assert.equal(stored.content, 'second');
  assert.equal(stored.version, doc.version + 2);
  assert.equal(ed.alerts.length, 0, 'the tab never conflicts with itself');
});

test('409: banner, text kept, autosave stopped, draft kept, nothing retried or overwritten', async () => {
  const doc = await newDoc('base');
  const storage = memoryStorage();
  const a = await openEditor(doc.id, { storage });
  const b = await openEditor(doc.id, { storage });
  a.type('text from A');
  a.advance(1000);
  await a.idle();
  b.type('text from B');
  b.advance(1000);
  await b.idle();

  assert.equal(b.puts().length, 1);
  assert.match(b.bannerText(), /changed by someone else/);
  assert.match(b.bannerText(), /not saved/);
  assert.ok(b.button('Copy my text'));
  assert.ok(b.button('Reload (discard mine)'));
  assert.equal(b.content.value, 'text from B', 'the user\'s text stays in the editor');
  assert.equal((await serverDoc(doc.id)).content, 'text from A', 'the other writer\'s text is untouched');
  assert.equal(b.draft().content, 'text from B', 'the unsaved text is kept as a draft');

  b.type('text from B, more');
  b.advance(10000);
  await b.idle();
  assert.equal(b.puts().length, 1, 'autosave is stopped after a conflict');
  assert.equal(b.content.value, 'text from B, more');
  assert.equal((await serverDoc(doc.id)).content, 'text from A');
});

test('Copy my text puts the current editor text on the clipboard', async () => {
  const doc = await newDoc('base');
  const a = await openEditor(doc.id);
  const b = await openEditor(doc.id);
  a.type('A');
  a.advance(1000);
  await a.idle();
  b.type('my precious unsaved text');
  b.advance(1000);
  await b.idle();
  b.button('Copy my text').click();
  await b.idle();
  assert.deepEqual(b.copied, ['my precious unsaved text']);
});

test('Reload (discard mine) removes the own draft and reloads without the leave-page prompt', async () => {
  const doc = await newDoc('base');
  const storage = memoryStorage();
  const a = await openEditor(doc.id, { storage });
  const b = await openEditor(doc.id, { storage });
  a.type('A');
  a.advance(1000);
  await a.idle();
  b.type('B');
  b.advance(1000);
  await b.idle();
  assert.ok(b.draft());
  assert.equal(b.unload().prevented, true, 'before choosing, leaving would lose the text, so the browser is asked');
  b.button('Reload (discard mine)').click();
  assert.equal(b.log.reloads, 1);
  assert.equal(b.draft(), null);
  assert.equal(b.unload().prevented, false, 'no prompt for the deliberate reload');
  // after the reload the page shows the server version and no draft banner
  const fresh = await openEditor(doc.id, { storage });
  assert.equal(fresh.content.value, 'A');
  assert.equal(fresh.bannerText(), '');
});

test('two tabs: a successful save in one tab does not erase the other tab\'s unsent draft', async () => {
  const doc = await newDoc('base');
  const storage = memoryStorage();
  const a = await openEditor(doc.id, { storage });
  const b = await openEditor(doc.id, { storage });
  b.holdPuts();
  b.type('B was typing');
  b.advance(1000); // B writes its draft, its PUT is in flight
  const bDraft = b.draft();
  assert.equal(bDraft.content, 'B was typing');
  a.type('A saved');
  a.advance(1000);
  await a.idle(); // A succeeds and clears only a draft that it wrote itself
  assert.equal(a.puts().length, 1);
  assert.equal(b.draft().content, 'B was typing', 'B\'s draft survives A\'s successful save (not erased, not overwritten)');
  assert.equal(b.draft().tabId, bDraft.tabId);
  assert.equal(a.draft(), null, 'A removed only its own draft');
  assert.equal(storage.length, 1, 'exactly B\'s draft is left');
  b.releasePuts();
  await b.idle();
  assert.match(b.bannerText(), /changed by someone else/);
  assert.equal(b.draft().content, 'B was typing');
});

test('draft restore: offered on load, restored text is saved with the CURRENT server version', async () => {
  const doc = await newDoc('server text'); // version 2
  const storage = memoryStorage();
  storage.setItem('collabdocs:draft:' + doc.id + ':a-tab-that-is-gone', JSON.stringify({
    content: 'my old draft', baseVersion: 1, savedAt: new Date().toISOString(), tabId: 'a-tab-that-is-gone'
  }));
  const ed = await openEditor(doc.id, { storage });
  assert.match(ed.bannerText(), /unsaved draft/);
  assert.match(ed.bannerText(), /changed since that draft was written/, 'baseVersion differs, so the banner warns');
  assert.ok(ed.button('Restore my unsaved draft'));
  assert.ok(ed.button('Discard draft'));
  assert.equal(ed.content.value, 'server text', 'nothing is replaced before the user chooses');
  ed.button('Restore my unsaved draft').click();
  assert.equal(ed.content.value, 'my old draft');
  assert.equal(ed.bannerText(), '');
  ed.advance(1000);
  await ed.idle();
  assert.deepEqual(ed.puts()[0].body, { content: 'my old draft', version: doc.version }, 'saved with the current server version');
  assert.equal((await serverDoc(doc.id)).content, 'my old draft');
});

test('draft restore without a change in between: no "changed since" warning', async () => {
  const doc = await newDoc('server text');
  const storage = memoryStorage();
  storage.setItem('collabdocs:draft:' + doc.id + ':x', JSON.stringify({
    content: 'newer draft', baseVersion: doc.version, savedAt: new Date().toISOString(), tabId: 'x'
  }));
  const ed = await openEditor(doc.id, { storage });
  assert.match(ed.bannerText(), /unsaved draft/);
  assert.doesNotMatch(ed.bannerText(), /changed since/);
});

test('Discard draft removes it; a draft equal to the server text is dropped silently', async () => {
  const doc = await newDoc('server text');
  const storage = memoryStorage();
  const key = 'collabdocs:draft:' + doc.id + ':x';
  storage.setItem(key, JSON.stringify({ content: 'other', baseVersion: doc.version, savedAt: 'x', tabId: 'x' }));
  const ed = await openEditor(doc.id, { storage });
  ed.button('Discard draft').click();
  assert.equal(storage.getItem(key), null);
  assert.equal(ed.bannerText(), '');
  assert.equal(ed.content.value, 'server text');

  storage.setItem(key, JSON.stringify({ content: 'server text', baseVersion: doc.version, savedAt: 'x', tabId: 'x' }));
  const same = await openEditor(doc.id, { storage });
  assert.equal(same.bannerText(), '');
  assert.equal(storage.getItem(key), null, 'the stale draft is cleaned up');
});

test('leaving the page: prompt and keepalive PUT with the version when there are unsaved changes', async () => {
  const doc = await newDoc('base');
  const ed = await openEditor(doc.id);
  assert.equal(ed.unload().prevented, false, 'nothing to lose, no prompt');
  assert.equal(ed.puts().length, 0);
  ed.type('typed just before leaving');
  const event = ed.unload();
  assert.equal(event.prevented, true, 'the browser is asked to confirm leaving');
  assert.equal(event.returnValue, '');
  assert.equal(ed.puts().length, 1);
  assert.equal(ed.puts()[0].keepalive, true);
  assert.deepEqual(ed.puts()[0].body, { content: 'typed just before leaving', version: doc.version });
  await ed.idle();
  assert.equal((await serverDoc(doc.id)).content, 'typed just before leaving');
});

test('leaving while a conflict is showing: prompt, and no PUT is sent', async () => {
  const doc = await newDoc('base');
  const a = await openEditor(doc.id);
  const b = await openEditor(doc.id);
  a.type('A');
  a.advance(1000);
  await a.idle();
  b.type('B');
  b.advance(1000);
  await b.idle();
  const before = b.puts().length;
  assert.equal(b.unload().prevented, true);
  assert.equal(b.puts().length, before);
});

test('a flush that conflicts leaves the text recoverable as a draft on the next visit', async () => {
  const doc = await newDoc('base');
  const storage = memoryStorage();
  const a = await openEditor(doc.id, { storage });
  const b = await openEditor(doc.id, { storage });
  a.type('A won');
  a.advance(1000);
  await a.idle();
  b.type('B typed, then closed the tab');
  b.unload(); // keepalive PUT with the old version: the server answers 409 (nobody sees it)
  await b.idle();
  assert.equal((await serverDoc(doc.id)).content, 'A won');
  const next = await openEditor(doc.id, { storage });
  assert.match(next.bannerText(), /unsaved draft/);
  next.button('Restore my unsaved draft').click();
  assert.equal(next.content.value, 'B typed, then closed the tab');
});

test('the page works when localStorage is unavailable', async () => {
  const doc = await newDoc('base');
  const ed = await openEditor(doc.id, { storage: brokenStorage() });
  assert.equal(ed.content.value, 'base');
  ed.type('saved without storage');
  ed.advance(1000);
  await ed.idle();
  assert.equal((await serverDoc(doc.id)).content, 'saved without storage');
  assert.equal(ed.alerts.length, 0);
  const none = await openEditor(doc.id, { noStorage: true });
  assert.equal(none.content.value, 'saved without storage');
});

test('several leftover drafts: the newest differing one is offered, the others are cleaned up on restore', async () => {
  const doc = await newDoc('server text');
  const storage = memoryStorage();
  const put = (tab, content, savedAt) => storage.setItem('collabdocs:draft:' + doc.id + ':' + tab, JSON.stringify({
    content, baseVersion: doc.version, savedAt, tabId: tab
  }));
  put('old', 'older draft', '2026-01-01T10:00:00.000Z');
  put('new', 'newest draft', '2026-01-01T11:00:00.000Z');
  put('same', 'server text', '2026-01-01T12:00:00.000Z'); // already saved: silently dropped
  storage.setItem('collabdocs:draft:' + doc.id + ':broken', '{not json'); // unreadable: silently dropped
  storage.setItem('collabdocs:draft:some-other-doc:t', JSON.stringify({ content: 'x', savedAt: 'z' })); // other document: untouched
  const ed = await openEditor(doc.id, { storage });
  assert.match(ed.bannerText(), /unsaved draft/);
  assert.equal(ed.allDrafts().length, 2, 'the equal and the unreadable drafts are gone');
  ed.button('Restore my unsaved draft').click();
  assert.equal(ed.content.value, 'newest draft');
  assert.equal(ed.allDrafts().length, 1, 'only this tab\'s own draft entry remains');
  assert.equal(ed.draft().content, 'newest draft');
  assert.notEqual(storage.getItem('collabdocs:draft:some-other-doc:t'), null, 'drafts of other documents are never touched');
  ed.advance(1000);
  await ed.idle();
  assert.equal((await serverDoc(doc.id)).content, 'newest draft');
  assert.equal(ed.draft(), null, 'removed after the 200');
});
