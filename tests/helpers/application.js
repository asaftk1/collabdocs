// Shared setup for the application-layer unit tests (5b, NFR3): the use cases run on the in-memory
// repositories and the in-memory real-time service with the fake clock; nothing outside the process.
// `dispatch` records every event it is given and then runs the real dispatcher (effects visible on
// realtime.broadcasts / realtime.disconnectedFromDoc).
const crypto = require('node:crypto');
const assert = require('node:assert/strict');
const { createMemoryStorage, createFakeClock } = require('../fakes/memory-storage');
const { createMemoryRealtime } = require('../fakes/memory-realtime');
const { createDispatcher } = require('../../src/application/dispatcher');
const { createYjsEngine } = require('../../src/infrastructure/adapters/yjs');

function setup() {
  const clock = createFakeClock();
  const storage = createMemoryStorage({ clock });
  const realtime = createMemoryRealtime();
  const lines = [];
  const log = { error: (msg, err) => lines.push({ msg, error: err && err.message }) };
  const real = createDispatcher({ realtime, log });
  const dispatched = [];
  const dispatch = (events, context) => {
    dispatched.push(...events);
    real(events, context);
  };
  const deps = { documents: storage.documents, revisions: storage.revisions, users: storage.users, sessions: storage.sessions, realtime, collab: createYjsEngine(), now: () => new Date(clock.now()), dispatch };
  let n = 0;
  async function user() {
    n++;
    const id = crypto.randomUUID();
    const email = `user${n}@example.test`;
    await storage.users.createIfAbsent({ id, email, workosUserId: `user_${n}` });
    return { id, email };
  }
  const effects = () => [...realtime.broadcasts, ...realtime.disconnectedFromDoc];
  return { clock, storage, realtime, lines, dispatched, deps, user, effects };
}

// AC2: plain data only (an object with Object.prototype, an array of such, or a primitive), never a domain object.
function assertPlain(value) {
  if (value === null || typeof value !== 'object') return;
  if (Array.isArray(value)) return value.forEach(assertPlain);
  assert.equal(Object.getPrototypeOf(value), Object.prototype, 'not plain data: ' + (value.constructor && value.constructor.name));
  Object.values(value).forEach(assertPlain);
}

// Asserts that `promise` rejects with the given error name and code (ApplicationError / DomainError).
async function rejectsWith(promise, name, code, details) {
  await assert.rejects(promise, (err) => {
    assert.equal(err.name, name);
    assert.equal(err.code, code);
    if (details !== undefined) assert.deepEqual(err.details, details);
    return true;
  });
}

module.exports = { setup, assertPlain, rejectsWith };
