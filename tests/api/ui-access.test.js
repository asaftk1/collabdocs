// T-A3 (2f-5, AC-F5, AC-F8, P4-D7c): the page and the access levels: a Viewer's page is read-only and still receives text (R9),
// a demotion shows R7 for unsent text, a removal shows R8 and deletes the local copy, a restore converges with its banner,
// and a failing access/me keeps the page editable. Real pages (vm) against the running stack.
const test = require('node:test');
const assert = require('node:assert/strict');
const { app1, app2, entry, register, call, newDoc, stored, openPage, closeEditors, sleep, until } = require('../helpers/page-api');

test.after(closeEditors);

const grant = (owner, doc, user, level) => call(owner, 'PUT', '/api/docs/' + doc.id + '/access', { email: user.email, level });

test('R9: a Viewer\'s page is read-only with the "View only" badge, sends nothing, and still receives text', async () => {
  const [owner, viewer] = await Promise.all([register(entry), register(entry)]);
  const doc = await newDoc(owner);
  assert.equal((await grant(owner, doc, viewer, 'viewer')).status, 200);
  const o = await openPage(owner, doc.id, { replica: app1 });
  const v = await openPage(viewer, doc.id, { replica: app2 });
  assert.deepEqual([v.readOnly(), v.mode()], [true, 'View only']);
  assert.equal(v.button('Delete document'), null);
  o.type('text for the viewer');
  assert.ok(await until(() => v.text() === 'text for the viewer'));
  assert.equal(v.status(), 'Saved');
});

test('R7: an Editor demoted while holding unsent text sees the "no longer edit" banner and "Not saved"; Copy my text works', async () => {
  const [owner, editor] = await Promise.all([register(entry), register(entry)]);
  const doc = await newDoc(owner);
  assert.equal((await grant(owner, doc, editor, 'editor')).status, 200);
  const e = await openPage(editor, doc.id, { replica: app1 });
  e.socket().disconnect();
  e.type('typed before the demotion');
  assert.equal((await grant(owner, doc, editor, 'viewer')).status, 200);
  e.socket().connect();
  assert.ok(await until(() => e.bannerKinds().includes('forbidden'), 8000));
  assert.match(e.bannerText(), /You can no longer edit this document/);
  assert.equal(e.readOnly(), true);
  assert.equal(e.status(), 'Not saved', 'unsent text is never shown as Saved');
  e.button('Copy my text').click();
  await e.idle();
  assert.deepEqual(e.copied, ['typed before the demotion']);
  assert.equal((await stored(owner, doc.id)).content, '', 'the demoted editor\'s text did not reach the document');
});

test('R8: a member removed while the page is open sees "no longer available"; the text stays and the local copy is deleted', async () => {
  const [owner, editor] = await Promise.all([register(entry), register(entry)]);
  const doc = await newDoc(owner);
  assert.equal((await grant(owner, doc, editor, 'editor')).status, 200);
  const e = await openPage(editor, doc.id, { replica: app2 });
  e.type('my words');
  await until(() => e.status() === 'Saved');
  assert.equal((await call(owner, 'DELETE', '/api/docs/' + doc.id + '/access/' + (await call(editor, 'GET', '/api/auth/me')).body.id)).status, 204);
  assert.ok(await until(() => e.bannerKinds().includes('gone'), 8000));
  assert.match(e.bannerText(), /no longer available to you/);
  assert.equal(e.text(), 'my words', 'the text stays to be copied');
  assert.ok(await until(async () => (await e.copies()).length === 0), 'the local copy is deleted');
});

test('R9 fallback: when access/me fails the page keeps its current mode and stays editable', async () => {
  const user = await register(entry);
  const doc = await newDoc(user);
  const page = await openPage(user, doc.id, { respond: (method, url) => (url.endsWith('/access/me') ? { ok: false, status: 503, json: async () => ({}) } : null) });
  assert.equal(page.readOnly(), false);
  page.type('still editable');
  assert.ok(await until(async () => (await stored(user, doc.id)).content === 'still editable'));
});

test('restore: the other pages converge on the restored text and show the restored banner; the restorer\'s own page follows', { timeout: 3 * 60 * 1000 }, async () => {
  const [owner, editor] = await Promise.all([register(entry), register(entry)]);
  const doc = await newDoc(owner);
  assert.equal((await grant(owner, doc, editor, 'editor')).status, 200);
  const o = await openPage(owner, doc.id, { replica: app1 });
  o.type('good text');
  assert.ok(await until(async () => (await stored(owner, doc.id)).content === 'good text'));
  await sleep(61 * 1000); // past the 1-minute floor of the change-of-saver checkpoint (P4-D4)
  const version = (await stored(owner, doc.id)).version;
  assert.equal((await call(editor, 'PUT', '/api/docs/' + doc.id, { content: 'bad edit', version })).status, 200);
  assert.ok(await until(() => o.text() === 'bad edit'), 'the PUT reached the owner\'s page');
  const revisions = (await call(owner, 'GET', '/api/docs/' + doc.id + '/revisions')).body;
  assert.ok(revisions.length >= 1);
  const e = await openPage(editor, doc.id, { replica: app2 });
  const restoreFrom = revisions[revisions.length - 1].number;
  const current = (await stored(owner, doc.id)).version;
  assert.equal((await call(editor, 'POST', '/api/docs/' + doc.id + '/revisions/' + restoreFrom + '/restore', { version: current }, app2)).status, 200);
  assert.ok(await until(() => o.text() === 'good text' && e.text() === 'good text'), 'both pages show the restored text');
  assert.ok(await until(() => o.bannerKinds().includes('restored') && e.bannerKinds().includes('restored')), 'and the banner');
  assert.match(o.bannerText(), /restored/i);
});
