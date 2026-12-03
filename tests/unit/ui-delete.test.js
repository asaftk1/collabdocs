// The Delete button of public/doc.html (delete side task, DEL-1): shown to the owner only, asks for a confirmation, sends
// DELETE /api/docs/:id (C4) and leaves for the list on 204. Re-expressed in 2f-5 on the new page harness (same claims):
// the page runs in a vm with a fake DOM and stubbed answers, no server (see tests/helpers/editor.js).
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { openStubbed } = require('../helpers/page-stub');

const deleteRequests = (page) => page.requests.filter((r) => r.method === 'DELETE').map((r) => r.method + ' ' + r.url);

test('delete: the owner sees "Delete document"; an editor and a viewer do not', async () => {
  const owner = await openStubbed({ level: 'owner' });
  await owner.waitFor(() => owner.button('Delete document'));
  assert.equal(owner.button('Delete document').tagName, 'button');
  assert.equal(owner.button('Delete document').type, 'button');
  for (const level of ['editor', 'viewer']) {
    const page = await openStubbed({ level });
    await page.waitFor(() => page.state().level === level);
    assert.equal(page.button('Delete document'), null, level);
  }
});

test('delete: cancelling the confirmation sends no request', async () => {
  const page = await openStubbed({ level: 'owner', confirm: false });
  await page.waitFor(() => page.button('Delete document'));
  page.button('Delete document').click();
  await page.idle();
  assert.deepEqual(deleteRequests(page), []);
  assert.deepEqual(page.log.navigations, []);
});

test('delete: confirming sends DELETE /api/docs/:id and goes to the list on 204', async () => {
  const page = await openStubbed({ level: 'owner' });
  await page.waitFor(() => page.button('Delete document'));
  page.button('Delete document').click();
  await page.waitFor(() => page.log.navigations.includes('/'));
  assert.deepEqual(deleteRequests(page), ['DELETE /api/docs/d1']);
  assert.deepEqual(page.log.navigations, ['/']);
});

test('delete: a 404 shows the R8 "gone" banner and stays on the page', async () => {
  const page = await openStubbed({ level: 'owner', deleteStatus: 404 });
  await page.waitFor(() => page.button('Delete document'));
  page.button('Delete document').click();
  await page.waitFor(() => page.bannerKinds().includes('gone'));
  assert.deepEqual(page.log.navigations, []);
});
