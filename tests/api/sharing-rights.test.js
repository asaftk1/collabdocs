// Phase 4 AC3 (P4-D3, P4-D7c 7c-1 to 7c-3; plan 8.3): the full rights table for every document route, and the
// status order 401 -> 400 (input format) -> 404 (not a member) -> 403 (member without the right) ->
// 400 (domain rule) -> 409, through nginx on the real stack. The handlers hold no rule: every answer here
// comes from the domain (Document.can / assertCan) through the error mapper.
// The share route is rate limited per session (10 per minute, burst 10; P4-D7c 7c-5), so each scenario that
// shares uses its own owner and stays well under 11 shares.
const test = require('node:test');
const assert = require('node:assert/strict');
const { entry, rawCall, register } = require('../helpers/http');

const call = (user, method, path, body) => rawCall(entry, method, path, { cookie: user && user.cookie, body });
const status = async (user, method, path, body) => (await call(user, method, path, body)).status;

async function sharedDocument() {
  const [owner, editor, viewer, stranger] = await Promise.all([register(entry), register(entry), register(entry), register(entry)]);
  const doc = (await call(owner, 'POST', '/api/docs', { title: 'shared' })).body;
  assert.equal((await call(owner, 'PUT', `/api/docs/${doc.id}/access`, { email: editor.email, level: 'editor' })).status, 200);
  assert.equal((await call(owner, 'PUT', `/api/docs/${doc.id}/access`, { email: viewer.email, level: 'viewer' })).status, 200);
  return { owner, editor, viewer, stranger, doc };
}

test('AC3: the P4-D3 rights table on every route (owner, editor, viewer, not a member)', async () => {
  const { owner, editor, viewer, stranger, doc } = await sharedDocument();
  const users = [owner, editor, viewer, stranger];
  const d = `/api/docs/${doc.id}`;
  // [method, path, body, expected statuses for owner, editor, viewer, stranger]
  const table = [
    ['GET', d, undefined, [200, 200, 200, 404]],
    ['GET', d + '/access/me', undefined, [200, 200, 200, 404]],
    // A stale version shows the right without changing anything: members with the edit right get 409.
    ['PUT', d, { content: 'x', version: 99 }, [409, 409, 403, 404]],
    ['GET', d + '/revisions', undefined, [200, 200, 403, 404]],
    // Revision 99 does not exist: the right is checked before the revision is looked up (4a finding 7).
    ['GET', d + '/revisions/99', undefined, [404, 404, 403, 404]],
    ['POST', d + '/revisions/99/restore', { version: 1 }, [404, 404, 403, 404]],
    ['GET', d + '/access', undefined, [200, 403, 403, 404]],
    // Sharing with the owner: a domain-rule 400 for the owner, but 403 for an Editor (P4-D3 example).
    ['PUT', d + '/access', { email: owner.email, level: 'editor' }, [400, 403, 403, 404]],
    ['DELETE', d + '/access/' + owner.id, undefined, [400, 403, 403, 404]],
    ['DELETE', d, undefined, [null, 403, 403, 404]] // the owner's delete runs last, below
  ];
  for (const [method, path, body, expected] of table) {
    const got = [];
    for (const [i, user] of users.entries()) {
      got.push(expected[i] === null ? null : await status(user, method, path, body));
    }
    assert.deepEqual(got, expected, method + ' ' + path);
  }
  const levels = [];
  for (const user of users.slice(0, 3)) levels.push((await call(user, 'GET', d + '/access/me')).body);
  assert.deepEqual(levels, [{ level: 'owner' }, { level: 'editor' }, { level: 'viewer' }]);
  const list = (await call(owner, 'GET', d + '/access')).body;
  assert.deepEqual(list.map((g) => [g.email, g.level]).sort(), [[editor.email, 'editor'], [viewer.email, 'viewer']].sort());
  assert.deepEqual(Object.keys(list[0]).sort(), ['email', 'grantedAt', 'level', 'userId']);
  // The list shows shared documents to their members (shape unchanged); a stranger does not see it.
  for (const [user, sees] of [[owner, true], [editor, true], [viewer, true], [stranger, false]]) {
    const ids = (await call(user, 'GET', '/api/docs')).body.map((x) => x.id);
    assert.equal(ids.includes(doc.id), sees);
  }
  // Bodies: 403 and the domain-rule 400s keep their texts.
  assert.deepEqual((await call(viewer, 'PUT', d, { content: 'x', version: 1 })).body, { error: 'Forbidden' });
  assert.deepEqual((await call(owner, 'DELETE', d + '/access/me')).body, { error: 'The owner cannot leave the document; delete it instead' });
  assert.deepEqual((await call(owner, 'DELETE', d + '/access/' + owner.id)).body, { error: 'The owner cannot be removed' });
  // An Editor edits; then leaves (204) and is a stranger again; the owner removes the Viewer.
  assert.equal(await status(editor, 'PUT', d, { content: 'by the editor', version: 1 }), 200);
  assert.equal(await status(editor, 'DELETE', d + '/access/me'), 204);
  assert.equal(await status(editor, 'GET', d), 404);
  // Leave (P4-D3 row "Leave"): owner 400 (above), Editor 204 (above), Viewer 204, not a member 404.
  assert.equal(await status(stranger, 'DELETE', d + '/access/me'), 404);
  assert.equal(await status(viewer, 'DELETE', d + '/access/me'), 204);
  assert.equal(await status(viewer, 'GET', d), 404);
  assert.equal(await status(owner, 'DELETE', d + '/access/' + viewer.id), 204, 'removing someone who already left is still 204');
  const back = await call(owner, 'PUT', d + '/access', { email: viewer.email, level: 'viewer' });
  assert.equal(back.status, 200);
  assert.equal(await status(owner, 'DELETE', d + '/access/' + viewer.id), 204, 'the owner removes a Viewer');
  assert.equal(await status(viewer, 'GET', d), 404);
  assert.equal(await status(owner, 'DELETE', d), 204);
  assert.equal(await status(owner, 'GET', d), 404);
});

test('status order: 401 first, then input-format 400 before 404, domain-rule 400 only after 404 and 403', async () => {
  const { editor, viewer, stranger, doc } = await sharedDocument();
  const d = `/api/docs/${doc.id}`;
  assert.equal((await rawCall(entry, 'GET', d)).status, 401);
  assert.deepEqual((await call(stranger, 'GET', '/api/docs/not-a-uuid')).body, { error: 'Invalid document id' });
  assert.deepEqual((await call(stranger, 'PUT', d, { content: 1, version: 1 })).body, { error: 'Content must be a string' });
  assert.deepEqual((await call(stranger, 'PUT', d + '/access', { level: 'viewer' })).body, { error: 'Email is required' });
  assert.deepEqual((await call(stranger, 'GET', d + '/revisions/0')).body, { error: 'Invalid revision number' });
  assert.deepEqual((await call(stranger, 'POST', d + '/revisions/1/restore', {})).body, { error: 'Version is required' });
  assert.deepEqual((await call(stranger, 'DELETE', d + '/access/not-a-uuid')).body, { error: 'Invalid user id' });
  // An unknown level or an unknown email is a domain rule: 404 for a stranger, 403 for an Editor.
  for (const body of [{ email: viewer.email, level: 'admin' }, { email: 'nobody-' + doc.id + '@example.test', level: 'viewer' }]) {
    assert.equal(await status(stranger, 'PUT', d + '/access', body), 404);
    assert.equal(await status(editor, 'PUT', d + '/access', body), 403);
  }
});

test('share: grant, same-level re-grant, change, unknown level, unknown email (owner answers)', async () => {
  const [owner, friend] = await Promise.all([register(entry), register(entry)]);
  const doc = (await call(owner, 'POST', '/api/docs', { title: 'share flow' })).body;
  const path = `/api/docs/${doc.id}/access`;
  const first = await call(owner, 'PUT', path, { email: friend.email.toUpperCase(), level: 'editor' });
  assert.equal(first.status, 200);
  assert.deepEqual({ ...first.body, grantedAt: typeof first.body.grantedAt }, { userId: friend.id, email: friend.email, level: 'editor', grantedAt: 'string' });
  const again = await call(owner, 'PUT', path, { email: friend.email, level: 'editor' });
  assert.deepEqual([again.status, again.body], [200, first.body], 'a same-level re-grant changes nothing');
  const changed = await call(owner, 'PUT', path, { email: friend.email, level: 'viewer' });
  assert.deepEqual([changed.status, changed.body.level], [200, 'viewer']);
  assert.deepEqual((await call(friend, 'GET', `/api/docs/${doc.id}/access/me`)).body, { level: 'viewer' });
  assert.deepEqual((await call(owner, 'PUT', path, { email: friend.email, level: 'admin' })).body, { error: 'Level must be editor or viewer' });
  assert.deepEqual((await call(owner, 'PUT', path, { email: friend.email, level: 'owner' })).body, { error: 'Level must be editor or viewer' });
  assert.deepEqual((await call(owner, 'PUT', path, { email: 'nobody-' + doc.id + '@example.test', level: 'viewer' })).body, { error: 'No account with that email' });
});

test('POST: a title over 200 code points is a 400 "Title is too long"; 200 emoji are fine', async () => {
  const owner = await register(entry);
  const tooLong = await call(owner, 'POST', '/api/docs', { title: 'x'.repeat(201) });
  assert.deepEqual([tooLong.status, tooLong.body], [400, { error: 'Title is too long' }]);
  const emoji = String.fromCodePoint(0x1f600).repeat(200);
  const ok = await call(owner, 'POST', '/api/docs', { title: emoji });
  assert.deepEqual([ok.status, ok.body.title], [201, emoji]);
});
