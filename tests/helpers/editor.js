// Runs the inline script of public/doc.html in a vm context with a tiny fake DOM, fake timers and
// a fake localStorage. Its fetch calls go to the real API (the entry point of the running stack),
// so these tests exercise the real editor logic against the real server. It is not a browser:
// layout, the real beforeunload prompt, and real clipboard behavior still need a manual check.
const vm = require('node:vm');
const fs = require('node:fs');
const path = require('node:path');
const { webcrypto } = require('node:crypto');
const { io: ioClient } = require('socket.io-client');
const { client } = require('./http');

// Phase 2b: real Socket.IO clients opened by editor pages; closeEditors() ends them after a test file.
const openSockets = new Set();
function closeEditors() {
  for (const s of openSockets) {
    s.disconnect();
  }
  openSockets.clear();
}

const html = fs.readFileSync(path.join(__dirname, '..', '..', 'public', 'doc.html'), 'utf8');
const script = html.match(/<script>([\s\S]*?)<\/script>/)[1];

function makeElement(tagName) {
  const el = {
    tagName,
    children: [],
    parent: null,
    listeners: {},
    className: '',
    textContent: '',
    value: '',
    disabled: false,
    type: '',
    attrs: {},
    selected: false,
    appendChild(child) {
      child.parent = el;
      el.children.push(child);
      return child;
    },
    remove() {
      if (el.parent) {
        el.parent.children = el.parent.children.filter((c) => c !== el);
        el.parent = null;
      }
    },
    addEventListener(type, fn) {
      (el.listeners[type] = el.listeners[type] || []).push(fn);
    },
    setAttribute(key, value) {
      el.attrs[key] = value;
    },
    select() {
      el.selected = true;
    },
    click() {
      (el.listeners.click || []).forEach((fn) => fn({}));
    }
  };
  return el;
}

function memoryStorage() {
  const map = new Map();
  return {
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => map.set(k, String(v)),
    removeItem: (k) => map.delete(k),
    key: (i) => [...map.keys()][i] ?? null,
    get length() {
      return map.size;
    },
    map
  };
}

function brokenStorage() {
  const fail = () => {
    throw new Error('storage unavailable');
  };
  return { getItem: fail, setItem: fail, removeItem: fail, key: fail, get length() { return fail(); } };
}

async function openEditor(docId, options = {}) {
  const storage = options.storage || memoryStorage();
  const elements = {
    title: makeElement('h1'),
    content: makeElement('textarea'),
    banners: makeElement('div')
  };
  elements.content.disabled = true;

  // fake timers
  let now = 0;
  let nextTimer = 1;
  const timers = new Map();

  // fetch: every call is recorded; PUTs can be held back to simulate a request that is in flight
  const requests = [];
  const pending = new Set();
  const held = [];
  let holding = false;
  const alerts = [];
  const copied = [];
  const log = { reloads: 0, navigations: [] };

  const cookiePromise = options.cookie !== undefined ? Promise.resolve(options.cookie) : client.cookie();
  const cookieNow = await cookiePromise;

  function trackedFetch(url, opts = {}) {
    const method = opts.method || 'GET';
    requests.push({
      method,
      url,
      keepalive: !!opts.keepalive,
      body: opts.body ? JSON.parse(opts.body) : null
    });
    // A browser sends the session cookie on same-origin requests by itself; this harness adds it.
    // options.cookie: a fixed cookie (null = signed out); default: the test process's shared user.
    const stub = options.respond && options.respond(method, url, opts);
    const run = () => {
      const p = stub ? Promise.resolve(stub) : cookiePromise.then((cookie) =>
        fetch(client.base + url, { ...opts, headers: { ...(opts.headers || {}), ...(cookie ? { cookie } : {}) } })
      );
      pending.add(p);
      const done = () => pending.delete(p);
      p.then(done, done);
      return p;
    };
    if (holding && method === 'PUT') {
      return new Promise((resolve, reject) => {
        held.push(() => run().then(resolve, reject));
      });
    }
    return run();
  }

  const listeners = {};
  const context = {
    document: {
      getElementById: (name) => ({ title: elements.title, content: elements.content, banners: elements.banners }[name]),
      createElement: makeElement,
      title: '',
      execCommand: () => true
    },
    location: {
      pathname: '/doc.html',
      search: '?id=' + docId,
      reload: () => { log.reloads++; },
      set href(value) { log.navigations.push(value); },
      get href() { return '/doc.html?id=' + docId; }
    },
    navigator: { clipboard: { writeText: async (text) => { copied.push(text); } } },
    alert: (msg) => alerts.push(msg),
    console: { error: () => {}, log: () => {} },
    fetch: trackedFetch,
    setTimeout: (fn, ms) => {
      const timerId = nextTimer++;
      timers.set(timerId, { at: now + ms, fn });
      return timerId;
    },
    clearTimeout: (timerId) => timers.delete(timerId),
    URLSearchParams,
    TextEncoder,
    crypto: webcrypto,
    JSON,
    Date,
    Promise,
    addEventListener: (type, fn) => {
      (listeners[type] = listeners[type] || []).push(fn);
    }
  };
  if (options.noStorage !== true) {
    context.localStorage = storage;
  }
  // options.realtime: give the page a real Socket.IO client (the browser gets it from a script tag).
  // options.realtime.base: where it connects, e.g. the entry point or base + '/_replica/app1'.
  // The browser would send the cookie and its Origin by itself; the harness adds both headers.
  // options.respond(method, url): return a fake Response to stub a call (for example a 503).
  if (options.realtime) {
    const target = new URL((options.realtime.base || client.base) + '/');
    context.io = (opts) => {
      const headers = { origin: options.realtime.origin || new URL(client.base).origin };
      if (cookieNow) headers.cookie = cookieNow;
      const s = ioClient(target.origin, { ...opts, path: target.pathname + 'socket.io/', extraHeaders: headers, forceNew: true });
      openSockets.add(s);
      return s;
    };
  }
  context.window = context;
  vm.createContext(context);
  vm.runInContext(script, context);

  const editor = {
    storage,
    requests,
    alerts,
    copied,
    log,
    content: elements.content,
    title: elements.title,
    puts: () => requests.filter((r) => r.method === 'PUT'),
    gets: () => requests.filter((r) => r.method === 'GET'),
    // Phase 2b: page state for assertions
    state: () => vm.runInContext('({ version, localDirty, diverged, joined, conflict, lastSavedContent })', context),
    socket: () => vm.runInContext('socket', context),
    // wait (real time) until check() is true; socket events arrive asynchronously
    async waitFor(check, timeoutMs = 5000) {
      const start = Date.now();
      while (Date.now() - start < timeoutMs) {
        await editor.idle();
        if (check()) return true;
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
      return false;
    },
    bannerKinds: () => elements.banners.children.map((c) => c.className.replace('banner ', '')),
    hash: (text) => vm.runInContext('sha256Hex', context)(text),

    // wait until every network call and the code that follows it has finished
    async idle() {
      for (let i = 0; i < 50; i++) {
        while (pending.size > 0) {
          await Promise.all([...pending].map((p) => p.catch(() => {})));
          await new Promise((resolve) => setImmediate(resolve));
        }
        await new Promise((resolve) => setImmediate(resolve));
        if (pending.size === 0) {
          return;
        }
      }
    },
    type(text) {
      elements.content.value = text;
      (elements.content.listeners.input || []).forEach((fn) => fn({}));
    },
    advance(ms) {
      now += ms;
      for (const [timerId, t] of [...timers.entries()].sort((a, b) => a[1].at - b[1].at)) {
        if (t.at <= now && timers.has(timerId)) {
          timers.delete(timerId);
          t.fn();
        }
      }
    },
    holdPuts() {
      holding = true;
    },
    releasePuts() {
      holding = false;
      held.splice(0).forEach((go) => go());
    },
    unload() {
      const event = { prevented: false, returnValue: undefined, preventDefault() { this.prevented = true; } };
      (listeners.beforeunload || []).forEach((fn) => fn(event));
      // Phase 2b: the harness models a confirmed leave, so the page also gets pagehide.
      (listeners.pagehide || []).forEach((fn) => fn({}));
      return event;
    },
    // visible banner texts, and a button finder
    bannerText() {
      const out = [];
      const walk = (el) => {
        if (el.textContent) out.push(el.textContent);
        el.children.forEach(walk);
      };
      walk(elements.banners);
      return out.join(' | ');
    },
    button(label) {
      let found = null;
      const walk = (el) => {
        if (el.tagName === 'button' && el.textContent === label) found = el;
        el.children.forEach(walk);
      };
      walk(elements.banners);
      return found;
    },
    // this tab's own draft entry, and every draft entry stored for the document (any tab)
    draft() {
      try {
        const raw = storage.getItem('collabdocs:draft:' + docId + ':' + editor.tabId);
        return raw ? JSON.parse(raw) : null;
      } catch (err) {
        return null;
      }
    },
    allDrafts() {
      const out = [];
      for (let i = 0; i < storage.length; i++) {
        const key = storage.key(i);
        if (key.startsWith('collabdocs:draft:' + docId + ':')) out.push({ key, ...JSON.parse(storage.getItem(key)) });
      }
      return out;
    }
  };
  editor.tabId = vm.runInContext('tabId', context);
  await editor.idle();
  return editor;
}

module.exports = { openEditor, memoryStorage, brokenStorage, closeEditors };
