// The status line #message of public/share.html and public/history.html (UI look side task, change (b)):
// an error answer sets class "error", a completed action sets class "success", a neutral notice sets none.
// Each page's last inline script runs in a vm with a small fake DOM and stubbed fetch answers.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
const path = require('node:path');

function element() {
  const el = {
    children: [], listeners: {}, textContent: '', value: '', className: '', disabled: false, href: '',
    appendChild(child) { el.children.push(child); return child; },
    addEventListener(type, fn) { (el.listeners[type] = el.listeners[type] || []).push(fn); },
    async fire(type) { for (const fn of el.listeners[type] || []) await fn({ preventDefault() {} }); }
  };
  return el;
}

const json = (status, body) => ({ ok: status >= 200 && status < 300, status, json: async () => body });
const settle = () => new Promise((resolve) => setTimeout(resolve, 20));

// answer(method, url) -> [status, body]
async function openPage(file, ids, answer) {
  const html = fs.readFileSync(path.join(__dirname, '..', '..', 'public', file), 'utf8');
  const script = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].pop()[1];
  const els = Object.fromEntries(ids.map((id) => [id, element()]));
  const context = {
    document: { getElementById: (id) => els[id], createElement: element },
    location: { pathname: '/' + file, search: '?id=d1', href: '' },
    URLSearchParams, JSON, Date, encodeURIComponent,
    fetch: async (url, opts = {}) => json(...answer(opts.method || 'GET', url))
  };
  vm.createContext(context);
  vm.runInContext(script, context);
  await settle();
  return els;
}

const shareIds = ['back', 'message', 'list', 'grant', 'email', 'level'];
const historyIds = ['back', 'message', 'list', 'shown-title', 'shown', 'restore'];

test('share.html: a refused load is an error, a grant is a success', async () => {
  const refused = await openPage('share.html', shareIds, () => [403, { error: 'Forbidden' }]);
  assert.equal(refused.message.textContent, 'Only the owner can manage access.');
  assert.equal(refused.message.className, 'error');

  const grant = { userId: 'u2', email: 'b@example.test', level: 'editor', grantedAt: '2026-11-20T00:00:00Z' };
  const page = await openPage('share.html', shareIds, (method) => (method === 'PUT' ? [200, grant] : [200, []]));
  page.email.value = 'b@example.test';
  page.level.value = 'editor';
  await page.grant.fire('submit');
  await settle();
  assert.match(page.message.textContent, /^Shared with/);
  assert.equal(page.message.className, 'success');
});

test('history.html: no revisions is neutral, a restore is a success, a stale restore is an error', async () => {
  const doc = { id: 'd1', title: 'T', content: 'x', version: 3 };
  const revision = { number: 1, kind: 'checkpoint', restoredFrom: null, docVersion: 2, createdAt: '2026-11-20T00:00:00Z', byMe: true };
  const empty = await openPage('history.html', historyIds, (method, url) => (url.endsWith('/revisions') ? [200, []] : [200, doc]));
  assert.equal(empty.message.textContent, 'No earlier revisions yet.');
  assert.equal(empty.message.className, '');

  for (const [restoreStatus, kind] of [[200, 'success'], [409, 'error']]) {
    const page = await openPage('history.html', historyIds, (method, url) => {
      if (method === 'POST') return restoreStatus === 200 ? [200, { ...doc, version: 4 }] : [409, { error: 'Conflict', currentVersion: 4 }];
      if (url.endsWith('/revisions')) return [200, [revision]];
      if (url.endsWith('/revisions/1')) return [200, { ...revision, content: 'old' }];
      return [200, doc];
    });
    await page.list.children[0].children[0].fire('click');
    await settle();
    await page.restore.fire('click');
    await settle();
    assert.equal(page.message.className, kind, String(restoreStatus));
  }
});

// A label on every input (UI look side task): the row controls the share script creates name the person.
test('share.html: each access row labels its level select and Remove button', async () => {
  const grant = { userId: 'u2', email: 'b@example.test', level: 'viewer', grantedAt: '2026-11-20T00:00:00Z' };
  const page = await openPage('share.html', shareIds, () => [200, [grant]]);
  const [, levelCell, removeCell] = page.list.children[0].children;
  assert.equal(levelCell.children[0].ariaLabel, 'Access for b@example.test');
  assert.equal(removeCell.children[0].ariaLabel, 'Remove b@example.test');
  assert.equal(removeCell.children[0].textContent, 'Remove');
});
