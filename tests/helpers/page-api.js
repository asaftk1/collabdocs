// Editor pages (public/doc.html in a vm, tests/helpers/editor.js) against the running stack, for the api group (2f-5).
const { entry, rawCall, register } = require('./http');
const { openEditor, closeEditors, newBrowser } = require('./editor');

const urls = (process.env.API_URLS || entry).split(',').filter(Boolean);
const [app1, app2] = [urls[0], urls[urls.length - 1]];
const call = (user, method, path, body, base = entry) => rawCall(base, method, path, { cookie: user.cookie, body });
const newDoc = async (user, title = 'page test') => (await call(user, 'POST', '/api/docs', { title })).body;
const stored = async (user, docId) => (await call(user, 'GET', '/api/docs/' + docId)).body;

// Opens the page on a replica and waits for its first sync (or for it to stop). options: replica, browser, and any openEditor option.
async function openPage(user, docId, { replica = app1, wait = true, ...options } = {}) {
  const page = await openEditor(docId, { cookie: user.cookie, realtime: { base: replica }, browser: options.browser || newBrowser(), ...options });
  if (wait) await page.waitFor(() => page.state().everSynced || page.state().stopped || page.log.navigations.length > 0, 8000);
  return page;
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
async function until(check, timeoutMs = 6000, stepMs = 25) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    if (await check()) return true;
    await sleep(stepMs);
  }
  return !!(await check());
}

module.exports = { app1, app2, entry, register, call, newDoc, stored, openPage, openEditor, newBrowser, closeEditors, sleep, until };
