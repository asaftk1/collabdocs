// The Delete button of public/doc.html (delete side task, DEL-1): shown to the owner only, asks for a
// confirmation, sends DELETE /api/docs/:id (C4) and leaves for the list on 204. The page script runs in a
// vm with a small fake DOM and stubbed fetch answers (no server, no real-time), as in ui-save-status.test.js.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
const path = require('node:path');
const { webcrypto } = require('node:crypto');

const html = fs.readFileSync(path.join(__dirname, '..', '..', 'public', 'doc.html'), 'utf8');
const script = html.match(/<script>([\s\S]*?)<\/script>/)[1];

function element() {
  const el = {
    children: [], listeners: {}, textContent: '', value: '', className: '', disabled: false, readOnly: false,
    appendChild(child) { el.children.push(child); child.parent = el; return child; },
    remove() { if (el.parent) el.parent.children = el.parent.children.filter((c) => c !== el); },
    addEventListener(type, fn) { (el.listeners[type] = el.listeners[type] || []).push(fn); },
    setAttribute() {}
  };
  return el;
}

const json = (status, body) => ({ ok: status >= 200 && status < 300, status, json: async () => body });
const settle = () => new Promise((resolve) => setTimeout(resolve, 20));

async function openPage({ level, confirmAnswer = true, deleteStatus = 204 }) {
  const els = { title: element(), content: element(), banners: element(), links: element(), 'save-status': element() };
  const requests = [];
  const location = { search: '?id=d1', pathname: '/doc.html', href: '/doc.html?id=d1' };
  const doc = { id: 'd1', title: 'T', content: 'base', version: 1 };
  const context = {
    document: { getElementById: (name) => els[name], createElement: element, createTextNode: (t) => ({ textContent: t }), title: '' },
    location,
    URLSearchParams, TextEncoder, JSON, Date, Promise, Uint8Array, Uint32Array, DataView, Math,
    crypto: webcrypto,
    console: { error() {} },
    alert() {},
    confirm: () => confirmAnswer,
    setTimeout: () => 0,
    clearTimeout() {},
    addEventListener() {},
    fetch: async (url, opts = {}) => {
      requests.push((opts.method || 'GET') + ' ' + url);
      if (url.endsWith('/access/me')) return json(200, { level });
      if (opts.method === 'DELETE') return json(deleteStatus, null);
      return json(200, doc);
    }
  };
  context.window = context;
  vm.createContext(context);
  vm.runInContext(script, context);
  await settle();
  const button = () => els.links.children.find((c) => c.id === 'delete');
  return {
    button,
    requests,
    location,
    banners: els.banners,
    async click() { button().listeners.click.forEach((fn) => fn()); await settle(); }
  };
}

test('delete: the owner sees "Delete document"; an editor and a viewer do not', async () => {
  const owner = await openPage({ level: 'owner' });
  assert.equal(owner.button().textContent, 'Delete document');
  assert.equal(owner.button().type, 'button');
  for (const level of ['editor', 'viewer']) {
    assert.equal((await openPage({ level })).button(), undefined, level);
  }
});

test('delete: cancelling the confirmation sends no request', async () => {
  const page = await openPage({ level: 'owner', confirmAnswer: false });
  await page.click();
  assert.ok(!page.requests.some((r) => r.startsWith('DELETE')));
  assert.equal(page.location.href, '/doc.html?id=d1');
});

test('delete: confirming sends DELETE /api/docs/:id and goes to the list on 204', async () => {
  const page = await openPage({ level: 'owner' });
  await page.click();
  assert.ok(page.requests.includes('DELETE /api/docs/d1'));
  assert.equal(page.location.href, '/');
});

test('delete: a 404 shows the R8 "gone" banner and stays on the page', async () => {
  const page = await openPage({ level: 'owner', deleteStatus: 404 });
  await page.click();
  assert.equal(page.location.href, '/doc.html?id=d1');
  assert.ok(page.banners.children.some((b) => /\bgone\b/.test(b.className)));
});
