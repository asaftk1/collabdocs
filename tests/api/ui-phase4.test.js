// Phase 4d (P4-D7c 7c-7, 7c-8; P4-D7d 7d-6, 7d-7 and the R9 fallback): the client rules R6b, R7, R8, R9 in
// public/doc.html (through the unchanged Phase 2 editor harness, tests/helpers/editor.js), and the basic flows
// of public/share.html and public/history.html (a small fake DOM below). Every fetch goes to the real API.
// The R6b / history case waits about 61 s once: a revision needs the 1-minute change-of-saver floor (P4-D4).
const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { entry, rawCall, register } = require('../helpers/http');
const { openEditor, closeEditors } = require('../helpers/editor');
const { connected, join, closeAll, sleep } = require('../helpers/realtime');

test.after(() => {
  closeEditors();
  closeAll();
});
const urls = (process.env.API_URLS || entry).split(',').filter(Boolean);
const sha256 = (text) => crypto.createHash('sha256').update(text).digest('hex');
const call = (user, method, p, body) => rawCall(entry, method, p, { cookie: user.cookie, body });
const fail503 = () => new Response(JSON.stringify({ error: 'Storage unavailable' }), { status: 503, headers: { 'content-type': 'application/json' } });

async function sharedDoc(level, content = 'base') {
  const [owner, member] = await Promise.all([register(entry), register(entry)]);
  const doc = (await call(owner, 'POST', '/api/docs', { title: 'phase 4 ui' })).body;
  await call(owner, 'PUT', `/api/docs/${doc.id}`, { content, version: 1 });
  await call(owner, 'PUT', `/api/docs/${doc.id}/access`, { email: member.email, level });
  return { owner, member, doc };
}

test('R9: a Viewer\'s page is read-only with no autosave, and remote edits still apply (R1)', async () => {
  const { owner, member, doc } = await sharedDoc('viewer');
  const ed = await openEditor(doc.id, { cookie: member.cookie, realtime: { base: urls[urls.length - 1] } });
  assert.ok(await ed.waitFor(() => ed.state().joined));
  assert.equal(ed.content.readOnly, true);
  assert.ok(ed.requests.some((r) => r.url === `/api/docs/${doc.id}/access/me`), 'asked access/me on load');
  ed.type('base, typed anyway');
  ed.advance(2000);
  await ed.idle();
  assert.equal(ed.puts().length, 0, 'no autosave for a Viewer');
  const peer = await connected(urls[0], owner.cookie);
  await join(peer, doc.id);
  ed.content.value = 'base'; // the textarea is read-only in a browser; the harness can only reset it
  peer.emit('edit', { docId: doc.id, base: sha256('base'), from: 4, to: 4, text: '!' });
  assert.ok(await ed.waitFor(() => ed.content.value === 'base!'), 'R1 still applies');
  const own = await openEditor(doc.id, { cookie: owner.cookie });
  await own.idle();
  assert.equal(own.content.readOnly, false, 'the owner\'s page is editable');
});

test('R9 fallback and R7: access/me failing keeps the page editable; a save answered 403 shows R7 and stops autosave', async () => {
  const { member, doc } = await sharedDoc('viewer');
  const ed = await openEditor(doc.id, {
    cookie: member.cookie,
    respond: (method, url) => (url.endsWith('/access/me') ? fail503() : undefined)
  });
  await ed.idle();
  assert.ok(!ed.content.readOnly, 'on first load the mode stays editable when access/me fails (P2-D3c)');
  ed.type('my viewer text');
  ed.advance(1000);
  await ed.idle();
  assert.equal(ed.puts().length, 1);
  assert.deepEqual(ed.bannerKinds(), ['forbidden']);
  assert.match(ed.bannerText(), /You can no longer edit this document/);
  assert.equal(ed.content.value, 'my viewer text', 'the text stays on screen');
  assert.equal(ed.content.readOnly, true);
  assert.deepEqual(ed.alerts, [], 'no alert any more');
  ed.advance(5000);
  await ed.idle();
  assert.equal(ed.puts().length, 1, 'autosave stopped');
});

test('R8: a save answered 404 (removed meanwhile) shows R8 and keeps the text', async () => {
  const { owner, member, doc } = await sharedDoc('editor');
  const ed = await openEditor(doc.id, { cookie: member.cookie });
  await ed.idle();
  assert.equal(ed.content.readOnly, false);
  await call(owner, 'DELETE', `/api/docs/${doc.id}/access/${member.id}`);
  ed.type('typed after removal');
  ed.advance(1000);
  await ed.idle();
  assert.deepEqual(ed.bannerKinds(), ['gone']);
  assert.match(ed.bannerText(), /no longer available to you/);
  assert.equal(ed.content.value, 'typed after removal');
  assert.deepEqual(ed.alerts, []);
});

// ----- a small fake DOM for share.html and history.html -----
function element(tag) {
  const el = {
    tag, children: [], listeners: {}, textContent: '', value: '', disabled: false, href: '', type: '',
    appendChild(child) { el.children.push(child); return child; },
    addEventListener(type, fn) { (el.listeners[type] = el.listeners[type] || []).push(fn); },
    async fire(type, event = {}) { for (const fn of el.listeners[type] || []) await fn({ preventDefault() {}, ...event }); }
  };
  Object.defineProperty(el, 'textContent', {
    get() { return el._text || ''; },
    set(v) { el._text = v; if (v === '') el.children = []; }
  });
  return el;
}
const all = (el) => [el, ...el.children.flatMap(all)];

async function openPage(file, docId, cookie, ids) {
  const html = fs.readFileSync(path.join(__dirname, '..', '..', 'public', file), 'utf8');
  const script = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].pop()[1];
  const els = Object.fromEntries(ids.map((name) => [name, element(name)]));
  const pending = new Set();
  const requests = [];
  const location = { pathname: '/' + file, search: '?id=' + docId, href: '' };
  const context = {
    document: { getElementById: (name) => els[name], createElement: element },
    location,
    URLSearchParams,
    JSON,
    Date,
    encodeURIComponent,
    fetch: (url, opts = {}) => {
      requests.push({ method: opts.method || 'GET', url });
      const p = fetch(entry + url, { ...opts, headers: { ...(opts.headers || {}), cookie } });
      pending.add(p);
      p.finally(() => pending.delete(p));
      return p;
    }
  };
  vm.createContext(context);
  vm.runInContext(script, context);
  const idle = async () => {
    for (let i = 0; i < 20; i++) {
      await Promise.allSettled([...pending]);
      await new Promise((r) => setTimeout(r, 5));
    }
  };
  await idle();
  return { els, requests, location, idle };
}

test('share.html: the owner lists access, grants, changes a level and removes; others get a message', async () => {
  const { owner, member, doc } = await sharedDoc('viewer');
  const third = await register(entry);
  const page = await openPage('share.html', doc.id, owner.cookie, ['back', 'message', 'list', 'grant', 'email', 'level']);
  assert.equal(page.els.back.href, '/doc.html?id=' + doc.id);
  assert.equal(page.els.list.children.length, 1);
  assert.equal(page.els.list.children[0].children[0].textContent, member.email);
  page.els.email.value = third.email;
  page.els.level.value = 'editor';
  await page.els.grant.fire('submit');
  await page.idle();
  assert.match(page.els.message.textContent, /Shared with/);
  assert.equal(page.els.list.children.length, 2);
  const memberRow = page.els.list.children.find((row) => row.children[0].textContent === member.email);
  const select = memberRow.children[1].children[0];
  select.value = 'editor';
  await select.fire('change');
  await page.idle();
  assert.deepEqual((await call(member, 'GET', `/api/docs/${doc.id}/access/me`)).body, { level: 'editor' });
  const removeButton = page.els.list.children.find((row) => row.children[0].textContent === third.email).children[2].children[0];
  await removeButton.fire('click');
  await page.idle();
  assert.equal((await call(third, 'GET', `/api/docs/${doc.id}`)).status, 404);
  const asMember = await openPage('share.html', doc.id, member.cookie, ['back', 'message', 'list', 'grant', 'email', 'level']);
  assert.equal(asMember.els.message.textContent, 'Only the owner can manage access.');
});

test('R6b + history.html: an Editor restores from the history page; the owner\'s clean tab re-reads (restored: true); a dirty tab keeps its text', { timeout: 3 * 60 * 1000 }, async () => {
  const { owner, member, doc } = await sharedDoc('editor', 'good text');
  await sleep(61 * 1000); // past the 1-minute floor: the Editor's save records the owner's text
  assert.equal((await call(member, 'PUT', `/api/docs/${doc.id}`, { content: 'bad edit', version: 2 })).status, 200);
  const clean = await openEditor(doc.id, { cookie: owner.cookie, realtime: { base: urls[0] } });
  assert.ok(await clean.waitFor(() => clean.state().joined));
  const dirty = await openEditor(doc.id, { cookie: owner.cookie, realtime: { base: urls[urls.length - 1] } });
  assert.ok(await dirty.waitFor(() => dirty.state().joined));
  await clean.waitFor(() => false, 200);
  clean.advance(1000); // past the one-resync-per-second limit (fake timers), as the Phase 2 UI tests do
  dirty.type('bad edit, mine unsaved');
  const dirtyGets = dirty.gets().length;
  const history = await openPage('history.html', doc.id, member.cookie, ['back', 'message', 'list', 'shown-title', 'shown', 'restore']);
  assert.equal(history.els.list.children.length, 1);
  await history.els.list.children[0].children[0].fire('click');
  await history.idle();
  assert.equal(history.els.shown.textContent, 'good text');
  assert.equal(history.els.restore.disabled, false);
  await history.els.restore.fire('click');
  await history.idle();
  assert.match(history.els.message.textContent, /Restored revision #1/);
  assert.ok(await clean.waitFor(() => clean.content.value === 'good text'), 'R6b: the clean tab re-read the restored text');
  assert.equal(clean.state().version, 4);
  await dirty.waitFor(() => false, 300);
  assert.equal(dirty.content.value, 'bad edit, mine unsaved', 'R2: a dirty tab keeps its text');
  assert.equal(dirty.gets().length, dirtyGets, 'and makes no GET');
  assert.equal(history.els.list.children.length, 3, 'the list now shows before_restore and restore');
  // P4-D4 4b (4d review 3): the page restores with the version it has seen; a save since then is a 409.
  assert.equal((await call(owner, 'PUT', `/api/docs/${doc.id}`, { content: 'saved meanwhile', version: 4 })).status, 200);
  await history.els.list.children[0].children[0].fire('click');
  await history.idle();
  await history.els.restore.fire('click');
  await history.idle();
  assert.match(history.els.message.textContent, /changed since you opened this page; nothing was restored/);
  assert.equal((await call(owner, 'GET', `/api/docs/${doc.id}`)).body.content, 'saved meanwhile');
});
