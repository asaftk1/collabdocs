// T-A2 (2f-5, AC-F1, AC-F7, FR3, P1-FR3): pages on both replicas converge with no 409 and no lost text, including offline edits,
// three editors, a late joiner and a replayed update. Real pages (vm) and real sockets against the running stack.
const test = require('node:test');
const assert = require('node:assert/strict');
const { app1, app2, entry, register, call, newDoc, stored, openPage, closeEditors, sleep, until } = require('../helpers/page-api');
const { Y } = require('../helpers/editor');

test.after(closeEditors);

const same = (...pages) => pages.every((p) => p.text() === pages[0].text());
const setup = async (n = 2) => {
  const user = await register(entry);
  const doc = await newDoc(user);
  const pages = [];
  for (let i = 0; i < n; i++) pages.push(await openPage(user, doc.id, { replica: i % 2 === 0 ? app1 : app2 }));
  return { user, doc, pages };
};

test('a peer on the other replica converges on what the first page typed', async () => {
  const { pages: [a, b] } = await setup();
  a.type('hello from a');
  assert.ok(await until(() => b.text() === 'hello from a'));
});

test('concurrent typing on both replicas converges with no 409 and nothing lost', async () => {
  const { user, doc, pages: [a, b] } = await setup();
  a.type('AAAA');
  b.type('BBBB'); // at the same moment: neither has seen the other's text
  assert.ok(await until(() => same(a, b) && a.text().length === 8));
  assert.ok(a.text().includes('AAAA') && a.text().includes('BBBB'));
  assert.ok(await until(async () => (await stored(user, doc.id)).content === a.text()), 'and the server stored the merge');
  assert.equal(a.requests.filter((r) => r.method === 'PUT').length, 0, 'no PUT, so no 409 to handle');
});

test('catch-up after a reconnect: a page that was away gets what the others typed', async () => {
  const { pages: [a, b] } = await setup();
  b.socket().disconnect();
  a.type('typed while b was away');
  await sleep(300);
  assert.equal(b.text(), '');
  b.socket().connect();
  assert.ok(await until(() => b.text() === 'typed while b was away'));
});

test('surrogate pairs: an emoji typed on one page is the same emoji on the peer', async () => {
  const { pages: [a, b] } = await setup();
  a.type('smile \u{1F600} done');
  a.type('\u{1F600}', 6);
  assert.ok(await until(() => same(a, b) && b.text().includes('\u{1F600}')));
  assert.equal(b.text(), a.text());
  assert.equal([...b.text()].filter((c) => c === '\u{1F600}').length, 2);
});

test('logout closes the page\'s socket and sends the page to login; the unsent text stays in its local copy', async () => {
  const { user, doc, pages: [a] } = await setup(1);
  a.socket().disconnect();
  a.type('unsent text');
  await sleep(150);
  a.socket().connect();
  assert.ok(await until(() => a.state().synced));
  assert.ok([200, 204].includes((await call(user, 'POST', '/api/auth/logout', {})).status));
  // The server closes the sockets before it deletes the session row, so the page's first check (access/me) can still be
  // authorized; the page then leaves on its reconnect (handshake "unauthorized", then auth/me 401). The page's timers are
  // fake in this harness, so the wait advances them, as a browser's clock would.
  assert.ok(await until(() => { a.advance(1000); return a.log.navigations.length > 0; }, 8000), 'the page left for login');
  assert.equal(a.log.navigations[0], '/login.html?next=' + encodeURIComponent('/doc.html?id=' + doc.id));
  assert.equal((await a.copies()).length, 1, 'the copy is kept for the same user');
});

test('a handshake refused for its Origin while the session is valid does not send the user to login', async () => {
  const user = await register(entry);
  const doc = await newDoc(user);
  const page = await openPage(user, doc.id, { wait: false, realtime: { base: app1, origin: 'http://evil.example' } });
  await sleep(1500);
  assert.deepEqual(page.log.navigations, []);
  assert.equal(page.state().everSynced, false);
});

test('offline edits on both pages merge when they return', async () => {
  const { user, doc, pages: [a, b] } = await setup();
  a.socket().disconnect();
  b.socket().disconnect();
  a.type('offline A. ');
  b.type('offline B.');
  a.socket().connect();
  b.socket().connect();
  assert.ok(await until(() => same(a, b) && a.text().length === 'offline A. offline B.'.length));
  assert.ok(a.text().includes('offline A. ') && a.text().includes('offline B.'));
  assert.ok(await until(async () => (await stored(user, doc.id)).content === a.text()));
});

test('a delete and an insert at the same time converge', async () => {
  const { pages: [a, b] } = await setup();
  a.type('0123456789');
  assert.ok(await until(() => b.text() === '0123456789'));
  const t = a.ydoc().getText('t');
  a.ydoc().transact(() => t.delete(2, 4), 'editor'); // removes "2345"
  b.type('X', 4); // inserts inside the removed range
  assert.ok(await until(() => same(a, b) && b.text().includes('X') && !b.text().includes('3')));
  assert.equal(a.text(), b.text());
});

test('inserts at the same position are identical everywhere', async () => {
  const { pages: [a, b, c] } = await setup(3);
  a.type('1', 0);
  b.type('2', 0);
  c.type('3', 0);
  assert.ok(await until(() => same(a, b, c) && a.text().length === 3));
  assert.deepEqual([...a.text()].sort(), ['1', '2', '3']);
});

test('three pages converge on interleaved typing', async () => {
  const { user, doc, pages: [a, b, c] } = await setup(3);
  for (let i = 0; i < 5; i++) {
    a.type('a' + i);
    b.type('b' + i);
    c.type('c' + i);
    await sleep(40);
  }
  assert.ok(await until(() => same(a, b, c) && a.text().length === 30, 8000));
  assert.ok(await until(async () => (await stored(user, doc.id)).content === a.text()));
});

test('a late joiner gets the full state', async () => {
  const { user, doc, pages: [a, b] } = await setup();
  a.type('one ');
  b.type('two ');
  assert.ok(await until(() => same(a, b) && a.text().length === 8));
  const late = await openPage(user, doc.id, { replica: app2 });
  // the other replica's state can be about one persist tick (1 s) behind for a late joiner (P2-F1 D1): the full state arrives with it
  assert.ok(await until(() => late.text() === a.text()), late.text());
});

test('a replayed update has no effect', async () => {
  const { pages: [a, b] } = await setup();
  const seen = [];
  a.ydoc().on('update', (u) => seen.push(u));
  a.type('once');
  assert.ok(await until(() => b.text() === 'once'));
  for (let i = 0; i < 3; i++) a.socket().emit('update', { docId: a.docId, update: seen[0] }, () => {});
  await sleep(300);
  assert.equal(b.text(), 'once');
  assert.equal(a.text(), 'once');
});

test('a page whose text is huge still converges: a 50,000-character insert reaches the peer', async () => {
  const { pages: [a, b] } = await setup();
  const big = 'z'.repeat(50000);
  a.type(big);
  assert.ok(await until(() => b.text() === big, 8000));
});
