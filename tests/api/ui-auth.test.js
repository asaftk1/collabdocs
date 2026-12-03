// Phase 2a: the editor page without a valid session (fake DOM, see tests/helpers/editor.js).
// On a 401 the page goes to the login page with a same-origin return path; since 2f-5 its unsent text stays in the local copy.
const test = require('node:test');
const assert = require('node:assert/strict');
const { client, entry, rawCall, register } = require('../helpers/http');
const { openEditor, closeEditors } = require('../helpers/editor');

test.after(closeEditors);

const loginUrl = (id) => '/login.html?next=' + encodeURIComponent('/doc.html?id=' + id);

test('opening a document without a session redirects to login with the document as return path', async () => {
  const doc = (await client.post('/api/docs', { title: 'ui auth' })).body;
  const ed = await openEditor(doc.id, { cookie: null });
  assert.deepEqual(ed.log.navigations, [loginUrl(doc.id)]);
  assert.equal(ed.editor(), null, 'nothing is shown or editable');
});

test('a session that ends while the page is open goes to login without a leave prompt; the text stays in the local copy', async () => {
  const { cookie } = await register(entry);
  const doc = (await rawCall(entry, 'POST', '/api/docs', { body: { title: 'ui auth 2' }, cookie })).body;
  const ed = await openEditor(doc.id, { cookie, realtime: {} });
  assert.ok(await ed.waitFor(() => ed.state().synced));
  assert.equal(ed.readOnly(), false);
  ed.socket().disconnect();
  ed.type('typed after the session ended');
  await new Promise((resolve) => setTimeout(resolve, 150)); // the local copy is written asynchronously
  assert.ok([200, 204].includes((await rawCall(entry, 'POST', '/api/auth/logout', { cookie, body: {} })).status));
  ed.socket().connect(); // the handshake is refused: the session is gone
  assert.ok(await ed.waitFor(() => ed.log.navigations.length > 0, 8000));
  assert.deepEqual(ed.log.navigations, [loginUrl(doc.id)]);
  assert.equal((await ed.copies()).length, 1, 'the unsent text is kept for after login');
  assert.equal(ed.unload().prevented, false, 'no "leave site?" prompt on the way to login');
  assert.deepEqual(ed.alerts, []);
});
