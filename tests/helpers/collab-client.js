// A collaborative-editing client for the Yjs path tests (2f-4): a socket on one replica (or the nginx entry) with a
// real Y.Doc kept in step like the page will do (2f-5): server `update` events are applied with origin 'remote',
// local edits are emitted as `update`, and the first `sync` fetches what the server has and sends what it lacks.
const Y = require('yjs');
const { connected, join, sleep } = require('./realtime');

// base: entry point or replica path. Resolves a client; `join` is the join ack, `syncAck` the sync ack.
async function openClient(base, cookie, docId, { sync = true } = {}) {
  const socket = await connected(base, cookie, { origin: new URL(base).origin });
  const client = { socket, docId, doc: new Y.Doc(), acks: [], events: [], joined: await join(socket, docId), syncAck: null };
  client.text = client.doc.getText('t');
  socket.on('update', (m) => Y.applyUpdate(client.doc, new Uint8Array(m.update), 'remote'));
  for (const name of ['saved', 'reset']) socket.on(name, (msg) => client.events.push({ name, msg }));
  client.doc.on('update', (update, origin) => {
    if (origin !== 'remote') socket.emit('update', { docId, update }, (a) => client.acks.push(a));
  });
  client.value = () => client.text.toString();
  client.type = (s, pos = client.text.length) => client.text.insert(pos, s);
  client.emitRaw = (update) => new Promise((resolve) => socket.emit('update', { docId, update }, resolve));
  client.sync = async () => {
    client.syncAck = await socket.timeout(5000).emitWithAck('sync', { docId, sv: Y.encodeStateVector(client.doc) });
    if (client.syncAck.ok) {
      Y.applyUpdate(client.doc, new Uint8Array(client.syncAck.update), 'remote');
      const lacking = Y.encodeStateAsUpdate(client.doc, new Uint8Array(client.syncAck.stateVector));
      if (lacking.length > 2) await client.emitRaw(lacking);
    }
    return client.syncAck;
  };
  // Polls until the text equals `expected` (a string or a predicate); resolves true or false.
  client.waitFor = async (expected, timeoutMs = 8000) => {
    const ok = typeof expected === 'function' ? expected : (v) => v === expected;
    const end = Date.now() + timeoutMs;
    while (Date.now() < end) {
      if (ok(client.value())) return true;
      await sleep(25);
    }
    return ok(client.value());
  };
  client.close = () => socket.disconnect();
  if (sync && client.joined.ok) await client.sync();
  return client;
}

module.exports = { openClient, Y };
