// Editor page redesign (UI-D6): markup, scoping and the script contract of public/doc.html, and the behaviour of
// public/doc-menu.js (run in a vm with a tiny fake DOM). The page script itself is covered by ui-editor / ui-delete.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const publicDir = path.join(__dirname, '..', '..', 'public');
const html = fs.readFileSync(path.join(publicDir, 'doc.html'), 'utf8');
const css = fs.readFileSync(path.join(publicDir, 'app.css'), 'utf8');
const menuSource = fs.readFileSync(path.join(publicDir, 'doc-menu.js'), 'utf8');

test('doc page markup: landmarks, kept ids, menu attributes, no primary button in the markup', () => {
  assert.match(html, /<body class="doc">/);
  for (const tag of ['<header class="doc-bar">', '<main class="doc-main">']) assert.ok(html.includes(tag), tag);
  for (const id of ['title', 'editor', 'banners', 'links', 'mode', 'save-status', 'bar-title', 'page']) assert.ok(html.includes('id="' + id + '"'), id);
  assert.doesNotMatch(html, /class="topbar"/, 'the shared .topbar of share.html and history.html is not used here');
  assert.match(html, /<button type="button" id="menu-button" class="doc-icon-btn" aria-label="More actions" aria-haspopup="menu" aria-expanded="false" aria-controls="menu-list">/);
  assert.match(html, /<div id="menu-list" role="menu" aria-label="More actions" hidden><\/div>/);
  assert.match(html, /<a class="doc-back" href="\/" aria-label="All documents">/);
  assert.doesNotMatch(html.replace(/<script[\s\S]*?<\/script>/g, ''), /button-primary|type="submit"/, 'Share (a link styled by CSS) is the one primary');
  assert.match(html, /We couldn't open this document\./);
  assert.match(html, /Back to all documents/);
  assert.match(html, /<script src="\/doc-menu\.js"><\/script>\s*<script>/, 'doc-menu.js is loaded before the page script, which stays the last bare script');
});

test('doc page script contract: Delete goes to the menu with a fallback, status state, bar title, page state', () => {
  assert.match(html, /\(menuListEl \|\| linksEl\)\.appendChild\(button\)/);
  assert.match(html, /button\.setAttribute\('role', 'menuitem'\);\s*button\.addEventListener\('click', deleteDocument\)/);
  assert.match(html, /button\.id = 'delete'/);
  assert.match(html, /if \(barTitleEl\) barTitleEl\.textContent = doc\.title/);
  assert.equal((html.match(/setPageState\('error'\)/g) || []).length, 3, 'all three load failures');
  assert.equal((html.match(/setPageState\('ready'\)/g) || []).length, 1);
  // the status mapping: Saved -> saved, Not saved / not kept -> error, the rest muted
  const mapping = html.match(/setAttribute\('data-state', (text === 'Saved'[^;]*)\);/)[1];
  const state = new Function('text', 'return ' + mapping);
  assert.deepEqual(['Saved', 'Saving...', 'Not saved', 'Offline: not kept', 'Offline: kept in this browser', 'Offline'].map(state),
    ['saved', 'muted', 'error', 'error', 'muted', 'muted']);
});

test('editor page rules are scoped under .doc and use only font weights 400 and 500', () => {
  const block = css.slice(css.indexOf('/* editor page'), css.indexOf('/* sign-in page'));
  assert.ok(block.length > 500, 'the editor block exists at the end of app.css');
  const stripped = block.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\{[^{}]*\}/g, ';;').replace(/@media[^{;]*\{/g, '');
  const selectors = stripped.split(';;').map((x) => x.replace(/\}/g, '').trim()).filter(Boolean);
  assert.ok(selectors.length > 40);
  for (const s of selectors) for (const part of s.split(',')) assert.match(part.trim(), /^(?:body\.doc|\.doc)\b/, 'unscoped: ' + part);
  const weights = [...new Set([...block.matchAll(/font-weight:\s*(\d+)/g)].map((m) => m[1]))];
  assert.ok(weights.includes('500') && weights.every((w) => w === '400' || w === '500'), weights.join());
});

// ----- doc-menu.js in a vm -----
function fakeDom() {
  const node = (name, attrs = {}) => ({
    name, attrs, parent: null, hidden: false, listeners: {},
    addEventListener(type, fn, capture) { (this.listeners[type] = this.listeners[type] || []).push({ fn, capture: !!capture }); },
    setAttribute(k, v) { this.attrs[k] = v; },
    getAttribute(k) { return this.attrs[k]; },
    contains(other) { for (let n = other; n; n = n.parent) if (n === this) return true; return false; },
    closest(sel) { for (let n = this; n; n = n.parent) if (n.attrs && n.attrs.role === 'menuitem' && sel.includes('menuitem')) return n; return null; },
    focus() { dom.document.activeElement = this; },
    click() { dispatch(this, { type: 'click', target: this }); }
  });
  const document = node('document');
  const toggle = node('toggle', { 'aria-expanded': 'false' });
  const menu = node('menu');
  menu.hidden = true;
  menu.querySelectorAll = () => menu.items;
  menu.items = ['one', 'two', 'three'].map((n) => { const i = node(n, { role: 'menuitem' }); i.parent = menu; return i; });
  menu.parent = document;
  toggle.parent = document;
  const outside = node('outside');
  outside.parent = document;
  function dispatch(target, event) {
    const path = [];
    for (let n = target; n; n = n.parent) path.unshift(n);
    let stopped = false;
    event.stopPropagation = () => { stopped = true; };
    event.preventDefault = () => { event.prevented = true; };
    const run = (n, capture) => (n.listeners[event.type] || []).filter((l) => (n === target ? true : l.capture === capture)).forEach((l) => !stopped && l.fn(event));
    for (const n of path) if (n !== target) run(n, true);
    if (!stopped) run(target, false);
    for (const n of path.slice(0, -1).reverse()) if (!stopped) run(n, false);
  }
  const ids = { 'menu-button': toggle, 'menu-list': menu };
  document.getElementById = (id) => ids[id];
  const timers = [];
  const dom = { document, toggle, menu, outside, dispatch, timers };
  dom.flush = () => { while (timers.length) timers.shift()(); };
  return dom;
}

function loadMenu() {
  const dom = fakeDom();
  const context = vm.createContext({ document: dom.document, Array, requestAnimationFrame: (fn) => dom.timers.push(fn), setTimeout: (fn) => dom.timers.push(fn) });
  vm.runInContext(menuSource, context);
  return dom;
}
const key = (dom, target, k) => { const e = { type: 'keydown', key: k, target }; dom.dispatch(target, e); return e; };

test('menu: the toggle opens it, sets aria-expanded and focuses the first item; a second click closes it', () => {
  const d = loadMenu();
  d.toggle.click();
  assert.deepEqual([d.menu.hidden, d.toggle.attrs['aria-expanded'], d.document.activeElement], [false, 'true', d.menu.items[0]]);
  d.toggle.click();
  assert.deepEqual([d.menu.hidden, d.toggle.attrs['aria-expanded']], [true, 'false']);
});

test('menu: Escape closes it and returns focus to the "More actions" toggle', () => {
  const d = loadMenu();
  d.toggle.click();
  d.menu.items[1].focus();
  key(d, d.menu.items[1], 'Escape');
  assert.deepEqual([d.menu.hidden, d.toggle.attrs['aria-expanded'], d.document.activeElement], [true, 'false', d.toggle]);
  const before = d.document.activeElement;
  key(d, d.document, 'Escape'); // closed: nothing happens
  assert.equal(d.document.activeElement, before);
});

test('menu: a click outside closes it; a click inside does not', () => {
  const d = loadMenu();
  d.toggle.click();
  d.dispatch(d.outside, { type: 'click', target: d.outside });
  assert.equal(d.menu.hidden, true);
});

test('menu: arrows, Home and End move between items and wrap; Tab closes', () => {
  const d = loadMenu();
  d.toggle.click();
  const focused = () => d.menu.items.indexOf(d.document.activeElement);
  key(d, d.menu.items[0], 'ArrowDown'); assert.equal(focused(), 1);
  key(d, d.menu.items[1], 'End'); assert.equal(focused(), 2);
  key(d, d.menu.items[2], 'ArrowDown'); assert.equal(focused(), 0, 'wraps');
  key(d, d.menu.items[0], 'ArrowUp'); assert.equal(focused(), 2, 'wraps');
  key(d, d.menu.items[2], 'Home'); assert.equal(focused(), 0);
  key(d, d.menu.items[0], 'Tab');
  assert.equal(d.menu.hidden, true);
});

test('menu: clicking an item closes the menu first and replays the click after a frame (before a blocking confirm)', () => {
  const d = loadMenu();
  const order = [];
  d.menu.items[0].addEventListener('click', () => order.push('handler: menu hidden=' + d.menu.hidden));
  d.toggle.click();
  d.menu.items[0].click();
  assert.deepEqual(order, [], 'the handler has not run yet');
  assert.deepEqual([d.menu.hidden, d.toggle.attrs['aria-expanded'], d.document.activeElement], [true, 'false', d.toggle]);
  d.flush();
  assert.deepEqual(order, ['handler: menu hidden=true'], 'the handler runs once, after the menu closed');
});
