// The real-browser smoke test of the editor page (P2-F1 part b, PL-5): a RELEASE GATE run once per phase, not part of `npm test`.
// It drives real headless Chrome through the DevTools protocol (no extra dependency: Node's WebSocket) against an isolated test
// stack, and checks what the vm tests cannot: the real CodeMirror editor, the real IndexedDB, focus and Tab, the focus ring, undo,
// the layout at 360 px and 1024 px, and what the real page does with a Viewer and with an over-limit paste.
// Run:  DEPLOY_SOURCE=worktree node tests/smoke/editor-smoke.js [screenshot-dir]     (Chrome must be installed; see docs/phase2f-plan.md)
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { up, compose, baseUrl } = require('../helpers/compose');
const { register, rawCall } = require('../helpers/http');

const shots = process.argv[2] || fs.mkdtempSync(path.join(os.tmpdir(), 'collabdocs-smoke-'));
fs.mkdirSync(shots, { recursive: true });
const port = 9333;
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const results = [];
const check = (name, ok, detail) => {
  results.push({ name, ok: !!ok });
  console.log((ok ? 'PASS ' : 'FAIL ') + name + (detail !== undefined ? '  [' + detail + ']' : ''));
};

class Cdp {
  constructor(ws) {
    this.ws = ws;
    this.id = 0;
    this.waiting = new Map();
    this.handlers = [];
    ws.onmessage = (e) => {
      const m = JSON.parse(e.data);
      if (m.id && this.waiting.has(m.id)) {
        const { resolve, reject } = this.waiting.get(m.id);
        this.waiting.delete(m.id);
        m.error ? reject(new Error(m.error.message)) : resolve(m.result);
      } else if (m.method) {
        this.handlers.forEach((h) => h(m));
      }
    };
  }
  send(method, params = {}, sessionId) {
    const id = ++this.id;
    this.ws.send(JSON.stringify({ id, method, params, sessionId }));
    return new Promise((resolve, reject) => this.waiting.set(id, { resolve, reject }));
  }
}

async function launch() {
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'collabdocs-chrome-'));
  const chrome = spawn('google-chrome', ['--headless=new', '--no-sandbox', '--disable-gpu', '--remote-debugging-port=' + port, '--user-data-dir=' + profile, 'about:blank'], { stdio: 'ignore' });
  let version;
  for (let i = 0; i < 100 && !version; i++) {
    try { version = await (await fetch('http://127.0.0.1:' + port + '/json/version')).json(); } catch (err) { await sleep(100); }
  }
  if (!version) throw new Error('Chrome did not start');
  const ws = new WebSocket(version.webSocketDebuggerUrl);
  await new Promise((resolve) => { ws.onopen = resolve; });
  return { chrome, cdp: new Cdp(ws), version: version.Browser };
}

// One browser tab with the user's session cookie. `errors` collects uncaught exceptions and console errors.
async function openTab(cdp, cookie, url, { width = 1024, height = 800, contextId } = {}) {
  const { targetId } = await cdp.send('Target.createTarget', { url: 'about:blank', browserContextId: contextId });
  const { sessionId } = await cdp.send('Target.attachToTarget', { targetId, flatten: true });
  const tab = { targetId, sessionId, errors: [] };
  cdp.handlers.push((m) => {
    if (m.sessionId !== sessionId) return;
    if (m.method === 'Runtime.exceptionThrown') tab.errors.push(m.params.exceptionDetails.text + ' ' + ((m.params.exceptionDetails.exception || {}).description || ''));
    if (m.method === 'Runtime.consoleAPICalled' && m.params.type === 'error') tab.errors.push(m.params.args.map((a) => a.value || a.description).join(' '));
  });
  const s = (method, params) => cdp.send(method, params, sessionId);
  await s('Runtime.enable');
  await s('Page.enable');
  await s('Network.enable');
  await s('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: width < 500 });
  if (cookie) await s('Network.setCookie', { name: 'sid', value: cookie.replace(/^sid=/, ''), url: baseUrl });
  tab.send = s;
  tab.eval = async (expression) => {
    const r = await s('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.text + ' ' + JSON.stringify(r.exceptionDetails.exception && r.exceptionDetails.exception.description));
    return r.result.value;
  };
  tab.until = async (expression, ms = 8000) => {
    const end = Date.now() + ms;
    while (Date.now() < end) {
      try { if (await tab.eval(expression)) return true; } catch (err) { /* page still loading */ }
      await sleep(50);
    }
    return false;
  };
  tab.goto = async (u) => { await s('Page.navigate', { url: u }); await sleep(200); };
  tab.shot = async (name) => {
    const { data } = await s('Page.captureScreenshot', { format: 'png' });
    fs.writeFileSync(path.join(shots, name + '.png'), Buffer.from(data, 'base64'));
  };
  tab.type = async (text) => { await s('Input.insertText', { text }); };
  tab.key = async (key, code, modifiers = 0, vk) => {
    await s('Input.dispatchKeyEvent', { type: 'rawKeyDown', key, code, modifiers, windowsVirtualKeyCode: vk });
    await s('Input.dispatchKeyEvent', { type: 'keyUp', key, code, modifiers, windowsVirtualKeyCode: vk });
  };
  tab.close = () => cdp.send('Target.closeTarget', { targetId });
  await tab.goto(url);
  return tab;
}

const editorText = (tab) => tab.eval("document.querySelector('.cm-content') ? document.querySelector('.cm-content').innerText.replace(/\\n$/, '') : null");
const status = (tab) => tab.eval("document.getElementById('save-status').textContent");

async function main() {
  await up();
  const { chrome, cdp, version } = await launch();
  console.log('Browser: ' + version + '; screenshots: ' + shots);
  try {
    const [owner, viewer] = await Promise.all([register(baseUrl), register(baseUrl)]);
    const call = (u, m, p, b) => rawCall(baseUrl, m, p, { cookie: u.cookie, body: b });
    const doc = (await call(owner, 'POST', '/api/docs', { title: 'Smoke test document' })).body;
    await call(owner, 'PUT', '/api/docs/' + doc.id + '/access', { email: viewer.email, level: 'viewer' });
    const url = baseUrl + '/doc.html?id=' + doc.id;
    const stored = async () => (await call(owner, 'GET', '/api/docs/' + doc.id)).body;

    // 1. load, mount, accessible name, status
    const a = await openTab(cdp, owner.cookie, url);
    check('the editor mounts and the page reaches "Saved"', await a.until("!!document.querySelector('.cm-editor') && document.getElementById('save-status').textContent === 'Saved'"));
    check('the editor has the accessible name "Document text" and role textbox', await a.eval("(() => { const c = document.querySelector('.cm-content'); return c.getAttribute('aria-label') === 'Document text' && c.getAttribute('role') === 'textbox'; })()"));
    check('aria-busy is cleared after the first sync', await a.eval("document.getElementById('editor').getAttribute('aria-busy') === 'false'"));

    // 2. typing, status rule, persistence
    await a.eval("document.querySelector('.cm-content').focus()");
    await a.type('Hello from the real browser. ');
    check('typing shows "Saving..." at once', (await status(a)) === 'Saving...', await status(a));
    check('the text reaches the document and the status becomes "Saved"', await a.until("document.getElementById('save-status').textContent === 'Saved'", 8000) && (await stored()).content === 'Hello from the real browser. ');

    // 3. Tab leaves the editor (no keyboard trap), the focus ring
    await a.eval("document.querySelector('.cm-content').focus()");
    const ring = await a.eval("(() => { const e = document.querySelector('.cm-editor'); const cs = getComputedStyle(e); return cs.outlineWidth + ' ' + cs.outlineStyle; })()");
    check('the focused editor has a 3 px focus ring', ring === '3px solid', ring);
    await a.key('Tab', 'Tab', 0, 9);
    await sleep(150);
    check('Tab moves focus out of the editor (no keyboard trap)', await a.eval("!document.querySelector('.cm-editor').contains(document.activeElement)"));

    // 4. undo of own typing
    await a.eval("document.querySelector('.cm-content').focus()");
    await a.type('UNDO ME');
    await a.key('z', 'KeyZ', 2, 90);
    await sleep(200);
    check('Ctrl+Z undoes the page\'s own typing', (await editorText(a)) === 'Hello from the real browser. ', JSON.stringify(await editorText(a)));

    // 5. second tab converges, both ways
    const b = await openTab(cdp, owner.cookie, url);
    await b.until("document.getElementById('save-status').textContent === 'Saved'");
    check('a second tab shows the text', (await editorText(b)) === 'Hello from the real browser. ');
    await b.eval("document.querySelector('.cm-content').focus()");
    await b.type('[tab b] ');
    check('tab A sees what tab B typed', await a.until("document.querySelector('.cm-content').innerText.includes('[tab b]')"));

    // 6. IndexedDB in the real browser: offline text survives closing the tab and is synced on return
    const copies = await a.eval("indexedDB.databases().then((d) => d.map((x) => x.name))");
    check('IndexedDB holds a local copy named for the user and the document', copies.some((n) => n.startsWith('collabdocs:') && n.endsWith(':' + doc.id)), JSON.stringify(copies));
    await a.eval("socket.disconnect(); 0");
    await a.eval("document.querySelector('.cm-content').focus()");
    await a.type('[typed offline] ');
    check('offline with unsent text shows "Offline: kept in this browser"', (await status(a)) === 'Offline: kept in this browser', await status(a));
    await sleep(500);
    await a.close();
    const c = await openTab(cdp, owner.cookie, url);
    check('after closing the tab, the unsent text is shown from the local copy on return', await c.until("document.querySelector('.cm-content') && document.querySelector('.cm-content').innerText.includes('[typed offline]')"));
    check('and it is synced to the server', await (async () => { for (let i = 0; i < 80; i++) { if ((await stored()).content.includes('[typed offline]')) return true; await sleep(100); } return false; })());
    await c.until("document.getElementById('save-status').textContent === 'Saved'");

    // 7. layout at 360 px and 1024 px
    await c.send('Emulation.setDeviceMetricsOverride', { width: 360, height: 700, deviceScaleFactor: 1, mobile: true });
    await sleep(300);
    const overflow = await c.eval("document.documentElement.scrollWidth - document.documentElement.clientWidth");
    check('no sideways scroll at 360 px', overflow <= 0, 'overflow ' + overflow);
    await c.shot('editor-360');
    await c.send('Emulation.setDeviceMetricsOverride', { width: 1024, height: 800, deviceScaleFactor: 1, mobile: false });
    await sleep(300);
    await c.shot('editor-1024');

    // 8. a Viewer: not editable, badge, still receives text
    // The Viewer is another person, so another browser profile: one profile holds one user's local copies at a time (P2-F1 b2).
    const { browserContextId } = await cdp.send('Target.createBrowserContext');
    const v = await openTab(cdp, viewer.cookie, url, { contextId: browserContextId });
    await v.until("document.getElementById('save-status').textContent === 'Saved'");
    check('a Viewer\'s editor is not editable and says it is read-only', await v.eval("(() => { const c = document.querySelector('.cm-content'); return c.getAttribute('contenteditable') === 'false' && c.getAttribute('aria-readonly') === 'true'; })()"));
    check('a Viewer sees the "View only" badge', (await v.eval("document.getElementById('mode').textContent")) === 'View only');
    await c.eval("document.querySelector('.cm-content').focus()");
    await c.type('[for the viewer] ');
    check('a Viewer still receives live text', await v.until("document.querySelector('.cm-content').innerText.includes('[for the viewer]')"));
    await v.shot('viewer-1024');

    // 9. an over-limit paste: banner, text kept, nothing reached the document
    const big = await openTab(cdp, owner.cookie, baseUrl + '/doc.html?id=' + (await call(owner, 'POST', '/api/docs', { title: 'big' })).body.id);
    await big.until("document.getElementById('save-status').textContent === 'Saved'");
    await big.eval("document.querySelector('.cm-content').focus()");
    await big.type('x'.repeat(102401));
    check('an over-limit paste shows the too_large banner', await big.until("!!document.querySelector('.banner.too_large')", 8000));
    const bigInfo = await big.eval("JSON.stringify({ editable: document.querySelector('.cm-content').getAttribute('contenteditable'), shown: document.querySelector('.cm-content').innerText.length, ytext: ytext.length, stopped })");
    check('and the editor is read-only with the text still shown', await big.eval("document.querySelector('.cm-content').getAttribute('contenteditable') === 'false' && ytext.length >= 102401"), bigInfo);
    await big.shot('too-large');

    // 10. no uncaught errors in any tab
    const errors = [].concat(...[a, b, c, v, big].map((t) => t.errors));
    check('no uncaught exception or console error in any tab', errors.length === 0, errors.join(' | ').slice(0, 1500));
  } finally {
    try { cdp.ws.close(); } catch (err) { /* closing */ }
    chrome.kill('SIGTERM');
    await compose(['down', '-v', '--remove-orphans']).catch(() => {});
  }
  const failed = results.filter((r) => !r.ok);
  console.log('\n' + (results.length - failed.length) + ' of ' + results.length + ' checks passed' + (failed.length ? '; FAILED: ' + failed.map((f) => f.name).join('; ') : ''));
  process.exit(failed.length ? 1 : 0);
}

main().catch((err) => { console.error(err); process.exit(1); });
