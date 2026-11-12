// Phase 2a: the editor page without a valid session (fake DOM, see tests/helpers/editor.js).
// On a 401 the page goes to the login page with a same-origin return path; unsent text stays in the draft.
const test = require('node:test');
const assert = require('node:assert/strict');
const { client, entry, rawCall } = require('../helpers/http');
const { openEditor, memoryStorage } = require('../helpers/editor');

const loginUrl = (id) => '/login.html?next=' + encodeURIComponent('/doc.html?id=' + id);

test('opening a document without a session redirects to login with the document as return path', async () => {
  const doc = (await client.post('/api/docs', { title: 'ui auth' })).body;
  const ed = await openEditor(doc.id, { cookie: null });
  assert.deepEqual(ed.log.navigations, [loginUrl(doc.id)]);
  assert.equal(ed.content.disabled, true, 'nothing is shown or editable');
});

test('a save rejected with 401 (session ended) goes to login without a leave prompt; the text stays in the draft', async () => {
  const user = await rawCall(entry, 'POST', '/api/auth/register', {
    body: { email: 'ui-' + Date.now() + '-' + process.pid + '@test.example', password: 'ui test password' }
  });
  const cookie = /sid=[0-9a-f]{64}/.exec(user.headers.get('set-cookie'))[0];
  const doc = (await rawCall(entry, 'POST', '/api/docs', { body: { title: 'ui auth 2' }, cookie })).body;
  const storage = memoryStorage();
  const ed = await openEditor(doc.id, { cookie, storage });
  assert.equal(ed.content.disabled, false);

  assert.equal((await rawCall(entry, 'POST', '/api/auth/logout', { cookie, body: {} })).status, 204);
  ed.type('typed after the session ended');
  ed.advance(1000);
  await ed.idle();
  assert.equal(ed.puts().length, 1);
  assert.deepEqual(ed.log.navigations, [loginUrl(doc.id)]);
  assert.equal(ed.draft().content, 'typed after the session ended', 'the unsent text is kept for after login');
  assert.equal(ed.unload().prevented, false, 'no "leave site?" prompt on the way to login');
  assert.deepEqual(ed.alerts, []);
});
