// Runs the shared storage contract against the real Postgres adapter (P3-D4, AC3 anti-drift).
// Started by tests/stack/contracts.test.js inside the app image on the test stack's network (Postgres is
// not published to the host), with DATABASE_URL from the app service. Every case writes its own
// randomly named users and documents, so it does not depend on what is already in the database.
const { after } = require('node:test');
const { createPostgresStorage } = require('../../src/infrastructure/adapters/postgres');
const documentsContract = require('./documents.contract');
const sessionsContract = require('./sessions.contract');
const usersContract = require('./users.contract');

const storage = createPostgresStorage({
  connectionString: process.env.DATABASE_URL,
  onIdleError: (err) => console.error('idle database client error: ' + err.message)
});
// On Postgres time is the database's own now(); "time passes" means waiting a little.
const make = async () => ({ storage, tick: () => new Promise((r) => setTimeout(r, 5)) });

documentsContract('postgres', make);
sessionsContract('postgres', make);
usersContract('postgres', make);

after(() => storage.close());
