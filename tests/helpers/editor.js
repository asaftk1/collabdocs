// Runs the inline script of public/doc.html in a vm context with a tiny fake DOM, fake timers and a fake IndexedDB
// (fake-indexeddb). The page is the glue around the vendored editor bundle (P2-F1 part b): the bundle is replaced by
// a test double (real yjs and real y-indexeddb, a recording `mount`), so the glue is tested, not CodeMirror itself.
// Two ways to give the page a server:
//   - options.realtime: a real Socket.IO client against the running stack, fetch goes to the real API (api group).
//   - options.server:   fakeServer(): a scripted socket with a real Y.Doc as the "server" and stubbed fetch answers
//                       (options.respond), no infrastructure (unit group).
// It is not a browser: layout, the real editor (focus ring, IME, undo) and the real clipboard are covered by the
// real-browser smoke test (docs/phase2f-plan.md, 2f-5 record) and its manual checklist.
const vm = require('node:vm');
const fs = require('node:fs');
const path = require('node:path');
const { webcrypto } = require('node:crypto');
const Y = require('yjs');
const { IDBFactory, IDBKeyRange } = require('fake-indexeddb');
const { IndexeddbPersistence } = require('y-indexeddb');

const openSockets = new Set();
function closeEditors() {
  for (const s of openSockets) s.disconnect();
  openSockets.clear();
}

const html = fs.readFileSync(path.join(__dirname, '..', '..', 'public', 'doc.html'), 'utf8');
const script = html.match(/<script>([\s\S]*?)<\/script>/g).map((s) => s.replace(/^<script>|<\/script>$/g, '')).find((s) => s.includes('const id = '));

// One browser profile: its IndexedDB survives page "reloads" inside a test (open the page again with the same browser).
function newBrowser() {
  return { indexedDB: new IDBFactory() };
}

function makeElement(tagName) {
  const el = {
    tagName, children: [], parent: null, listeners: {}, className: '', textContent: '', value: '', disabled: false,
    type: '', attrs: {}, id: '', href: '',
    appendChild(child) { child.parent = el; el.children.push(child); return child; },
    remove() { if (el.parent) { el.parent.children = el.parent.children.filter((c) => c !== el); el.parent = null; } },
    addEventListener(type, fn) { (el.listeners[type] = el.listeners[type] || []).push(fn); },
    setAttribute(key, value) { el.attrs[key] = value; },
    select() {},
    click() { (el.listeners.click || []).forEach((fn) => fn({})); }
  };
  return el;
}

// A scripted Socket.IO client. `handler(event, payload)` returns the ack for an event (or undefined for no ack).
function fakeSocketFactory(handler) {
  const sockets = [];
  const make = () => {
    const listeners = {};
    const sent = [];
    const s = {
      connected: false, sent,
      on(event, fn) { (listeners[event] = listeners[event] || []).push(fn); return s; },
      fire(event, ...args) { (listeners[event] || []).forEach((fn) => fn(...args)); },
      emit(event, payload, ack) {
        sent.push({ event, payload });
        const answer = handler ? handler(event, payload, s) : undefined;
        if (typeof ack === 'function' && answer !== undefined) setImmediate(() => ack(answer));
        return s;
      },
      timeout() {
        return { emit(event, payload, cb) { s.emit(event, payload, (answer) => cb(null, answer)); } };
      },
      connect() { s.connected = true; s.fire('connect'); },
      disconnect() { s.connected = false; s.fire('disconnect', 'io client disconnect'); },
      sentOf: (event) => sent.filter((m) => m.event === event)
    };
    sockets.push(s);
    return s;
  };
  return { make, sockets };
}

// The "server" of a unit test: a real Y.Doc answering join, sync and update like the gateway does.
function fakeServer(options = {}) {
  const doc = new Y.Doc();
  const text = doc.getText('t');
  if (options.text) text.insert(0, options.text);
  const server = {
    doc, text, generation: options.generation || 1, frozen: options.frozen || null, updates: [],
    answers: { join: { ok: true }, ...(options.answers || {}) },
    handler(event, payload, socket) {
      if (event === 'join') return server.answers.join;
      if (event === 'sync') {
        if (server.answers.sync) return server.answers.sync;
        const sv = new Uint8Array(payload.sv);
        return { ok: true, update: Y.encodeStateAsUpdate(doc, sv), stateVector: Y.encodeStateVector(doc), generation: server.generation, frozen: server.frozen };
      }
      if (event === 'update') {
        if (server.answers.update) return typeof server.answers.update === 'function' ? server.answers.update(payload) : server.answers.update;
        server.updates.push(payload.update);
        Y.applyUpdate(doc, new Uint8Array(payload.update), 'client');
        return { ok: true };
      }
      return undefined;
    }
  };
  server.sockets = fakeSocketFactory((event, payload, socket) => server.handler(event, payload, socket));
  return server;
}

async function openEditor(docId, options = {}) {
  const browser = options.browser || newBrowser();
  const elements = {
    title: makeElement('h1'), editor: makeElement('div'), banners: makeElement('div'), links: makeElement('span'),
    mode: makeElement('span'), 'save-status': makeElement('span')
  };

  let now = 0;
  let nextTimer = 1;
  const timers = new Map();
  const requests = [];
  const pending = new Set();
  const alerts = [];
  const copied = [];
  const log = { reloads: 0, navigations: [] };
  const mounts = [];
  const listeners = {};
  let realSocket = null;

  const { client } = require('./http');
  const cookieNow = options.cookie !== undefined ? options.cookie : (options.server ? null : await client.cookie());

  function trackedFetch(url, opts = {}) {
    const method = opts.method || 'GET';
    requests.push({ method, url, body: opts.body ? JSON.parse(opts.body) : null });
    const stub = options.respond && options.respond(method, url, opts);
    const run = () => {
      const p = stub ? Promise.resolve(stub) : fetch(client.base + url, { ...opts, headers: { ...(opts.headers || {}), ...(cookieNow ? { cookie: cookieNow } : {}) } });
      pending.add(p);
      const done = () => pending.delete(p);
      p.then(done, done);
      return p;
    };
    return run();
  }

  // The bundle double: real yjs, real y-indexeddb on the fake IndexedDB of this browser, a recording mount.
  class LocalCopy extends IndexeddbPersistence {
    constructor(name, doc) {
      globalThis.indexedDB = browser.indexedDB;
      globalThis.IDBKeyRange = IDBKeyRange;
      super(name, doc);
    }
    clearData() {
      globalThis.indexedDB = browser.indexedDB;
      return super.clearData();
    }
  }
  const CollabEditor = options.noBundle ? undefined : {
    Y,
    IndexeddbPersistence: LocalCopy,
    mount(args) {
      const m = { args, readOnly: !!args.readOnly, label: args.label, destroyed: false };
      m.setReadOnly = (on) => { m.readOnly = !!on; };
      m.focus = () => {};
      m.destroy = () => { m.destroyed = true; };
      mounts.push(m);
      return m;
    }
  };

  const context = {
    document: {
      getElementById: (name) => elements[name],
      createElement: makeElement,
      createTextNode: (t) => ({ textContent: t, children: [], tagName: '#text' }),
      body: makeElement('body'),
      title: '',
      execCommand: () => true
    },
    location: {
      pathname: '/doc.html', search: '?id=' + docId,
      reload: () => { log.reloads++; },
      set href(value) { log.navigations.push(value); },
      get href() { return '/doc.html?id=' + docId; }
    },
    navigator: { clipboard: { writeText: async (text) => { copied.push(text); } } },
    alert: (msg) => alerts.push(msg),
    confirm: () => options.confirm !== false,
    console: { error: () => {}, log: () => {} },
    fetch: trackedFetch,
    setTimeout: (fn, ms) => { const timerId = nextTimer++; timers.set(timerId, { at: now + ms, fn }); return timerId; },
    clearTimeout: (timerId) => timers.delete(timerId),
    URLSearchParams, TextEncoder, JSON, Date, Promise, Math, Uint8Array, Uint32Array, DataView, ArrayBuffer,
    crypto: webcrypto,
    addEventListener: (type, fn) => { (listeners[type] = listeners[type] || []).push(fn); },
    CollabEditor
  };
  if (options.noIndexedDb !== true) context.indexedDB = browser.indexedDB;

  if (options.server) {
    context.io = () => {
      const s = options.server.sockets.make();
      realSocket = s;
      return s;
    };
  } else if (options.realtime) {
    const { io: ioClient } = require('socket.io-client');
    const target = new URL((options.realtime.base || client.base) + '/');
    context.io = (opts) => {
      const headers = { origin: options.realtime.origin || new URL(client.base).origin };
      if (cookieNow) headers.cookie = cookieNow;
      const s = ioClient(target.origin, { ...opts, path: target.pathname + 'socket.io/', extraHeaders: headers, forceNew: true });
      openSockets.add(s);
      realSocket = s;
      return s;
    };
  }
  context.window = context;
  vm.createContext(context);
  vm.runInContext(script, context);

  const page = {
    docId, requests, alerts, copied, log, mounts, title: elements.title, browser,
    socket: () => realSocket,
    ydoc: () => vm.runInContext('ydoc', context),
    text: () => { const t = vm.runInContext('ytext', context); return t ? t.toString() : null; },
    state: () => vm.runInContext('({ joined, synced, everSynced, stopped, unsynced, needsSave, notSaved, pending, level, hadLocalState })', context),
    status: () => elements['save-status'].textContent,
    mode: () => elements.mode.textContent,
    editor: () => mounts[mounts.length - 1] || null,
    readOnly: () => { const m = mounts[mounts.length - 1]; return m ? m.readOnly : null; },
    busy: () => elements.editor.attrs['aria-busy'],
    async waitFor(check, timeoutMs = 5000) {
      const start = Date.now();
      while (Date.now() - start < timeoutMs) {
        await page.idle();
        if (await check()) return true;
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
      return !!(await check());
    },
    bannerKinds: () => elements.banners.children.map((c) => c.className.replace('banner ', '')),
    hash: (text) => vm.runInContext('sha256Hex', context)(text),
    async idle() {
      for (let i = 0; i < 50; i++) {
        while (pending.size > 0) {
          await Promise.all([...pending].map((p) => p.catch(() => {})));
          await new Promise((resolve) => setImmediate(resolve));
        }
        await new Promise((resolve) => setImmediate(resolve));
        if (pending.size === 0) return;
      }
    },
    // A local edit as the real editor makes it: a transaction on the shared text whose origin is not 'remote'.
    type(s, pos) {
      const t = vm.runInContext('ytext', context);
      page.ydoc().transact(() => t.insert(pos === undefined ? t.length : pos, s), 'editor');
    },
    advance(ms) {
      now += ms;
      for (const [timerId, t] of [...timers.entries()].sort((a, b) => a[1].at - b[1].at)) {
        if (t.at <= now && timers.has(timerId)) { timers.delete(timerId); t.fn(); }
      }
    },
    unload() {
      const event = { prevented: false, returnValue: undefined, preventDefault() { this.prevented = true; } };
      (listeners.beforeunload || []).forEach((fn) => fn(event));
      return event;
    },
    bannerText() {
      const out = [];
      const walk = (el) => { if (el.textContent) out.push(el.textContent); el.children.forEach(walk); };
      walk(elements.banners);
      return out.join(' | ');
    },
    button(label) {
      let found = null;
      const walk = (el) => { if (el.tagName === 'button' && el.textContent === label) found = el; el.children.forEach(walk); };
      walk(elements.banners);
      walk(elements.links);
      return found;
    },
    // Names of the databases in this browser's IndexedDB (the local copies).
    async copies() {
      return (await browser.indexedDB.databases()).map((d) => d.name).sort();
    }
  };
  await page.idle();
  return page;
}

module.exports = { openEditor, closeEditors, newBrowser, fakeServer, Y };
