// Stubbed REST answers and a scripted server for the page tests that need no infrastructure (tests/unit/ui-*.test.js).
const { openEditor, fakeServer, newBrowser } = require('./editor');

const json = (status, body) => ({ ok: status >= 200 && status < 300, status, json: async () => body });

// A page in a vm with a fake server. options: level, me (null = 401), serverText, generation, answers, browser, confirm,
// deleteStatus, noIndexedDb. `connect()` runs the socket handshake: connect -> join -> sync.
async function openStubbed(options = {}) {
  const server = fakeServer({ text: options.serverText, generation: options.generation, answers: options.answers, frozen: options.frozen });
  const me = options.me === undefined ? { id: 'u1', email: 'a@example.test' } : options.me;
  const respond = (method, url) => {
    if (url === '/api/auth/me') return me ? json(200, me) : json(401, null);
    if (url.endsWith('/access/me')) return json(options.accessStatus || 200, { level: options.level || 'owner' });
    if (method === 'DELETE') return json(options.deleteStatus || 204, null);
    if (url.startsWith('/api/docs/')) return json(200, { id: 'd1', title: 'T', content: '', version: 1 });
    return json(404, null);
  };
  const page = await openEditor('d1', { server, respond, browser: options.browser || newBrowser(), confirm: options.confirm, noIndexedDb: options.noIndexedDb, noBundle: options.noBundle });
  page.server = server;
  // the page starts with async steps (IndexedDB) that the REST tracking does not see: wait until it has created its socket
  await page.waitFor(() => server.sockets.sockets.length > 0 || page.state === undefined || options.accessStatus === 401 || options.me === null || options.noBundle, 3000);
  page.connect = async () => {
    server.sockets.sockets[server.sockets.sockets.length - 1].connect();
    await page.waitFor(() => page.state().synced || page.state().stopped, 1000);
    await page.idle();
  };
  page.fire = (event, payload) => server.sockets.sockets[server.sockets.sockets.length - 1].fire(event, payload);
  page.sock = () => server.sockets.sockets[server.sockets.sockets.length - 1];
  return page;
}

module.exports = { openStubbed, json, newBrowser };
