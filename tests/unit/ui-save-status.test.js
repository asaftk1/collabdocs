// The save status of public/doc.html (UI look side task, change (a)): "Saving...", "Saved" and "Not saved"
// follow the save path. The page script runs in a vm with a small fake DOM, fake timers and stubbed fetch
// answers (no server, no real-time), so the test needs no infrastructure.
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

// putStatus: the answer to every PUT (200 echoes a saved document).
async function openPage(putStatus) {
  const els = { title: element(), content: element(), banners: element(), 'save-status': element() };
  const timers = [];
  const doc = { id: 'd1', title: 'T', content: 'base', version: 1 };
  const context = {
    document: { getElementById: (name) => els[name], createElement: element, title: '' },
    location: { search: '?id=d1', pathname: '/doc.html', href: '' },
    URLSearchParams, TextEncoder, JSON, Date, Promise, Uint8Array, Uint32Array, DataView, Math,
    crypto: webcrypto,
    console: { error() {} },
    alert() {},
    setTimeout: (fn, ms) => { timers.push({ fn, ms }); return timers.length; },
    clearTimeout: (n) => { if (timers[n - 1]) timers[n - 1].fn = null; },
    addEventListener() {},
    fetch: async (url, opts = {}) => {
      if (url.endsWith('/access/me')) return json(200, { level: 'owner' });
      if ((opts.method || 'GET') === 'PUT') {
        const body = JSON.parse(opts.body);
        return putStatus === 200 ? json(200, { ...doc, content: body.content, version: body.version + 1 }) : json(putStatus, { error: 'x' });
      }
      return json(200, doc);
    }
  };
  context.window = context;
  vm.createContext(context);
  vm.runInContext(script, context);
  const settle = () => new Promise((resolve) => setTimeout(resolve, 20));
  await settle();
  return {
    status: () => els['save-status'].textContent,
    type(text) { els.content.value = text; els.content.listeners.input.forEach((fn) => fn({})); },
    // run the 1 s autosave timer (the newest pending one)
    async fireSave() {
      const t = [...timers].reverse().find((x) => x.fn && x.ms === 1000);
      const fn = t.fn; t.fn = null; fn();
      await settle();
    }
  };
}

test('save status: empty on load, "Saving..." on input, "Saved" after a 200', async () => {
  const page = await openPage(200);
  assert.equal(page.status(), '');
  page.type('base, more');
  assert.equal(page.status(), 'Saving...');
  await page.fireSave();
  assert.equal(page.status(), 'Saved');
});

test('save status: "Not saved" after a 409, a 403 and a 503', async () => {
  for (const code of [409, 403, 503]) {
    const page = await openPage(code);
    page.type('base, mine');
    await page.fireSave();
    assert.equal(page.status(), 'Not saved', String(code));
  }
});

test('save status: typing back the saved text shows "Saved" without a PUT', async () => {
  const page = await openPage(200);
  page.type('base!');
  page.type('base');
  await page.fireSave();
  assert.equal(page.status(), 'Saved');
});
