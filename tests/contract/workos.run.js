// Runs the shared identity contract against the real WorkOS adapter (src/infrastructure/adapters/workos.js) and the HTTP
// fake WorkOS of the test stack (P2-E3, P3-D4). Started by tests/stack/contracts.test.js inside the app
// image on the stack's network, with WORKOS_API_URL, WORKOS_API_KEY and WORKOS_CLIENT_ID from the app service.
const { createWorkosProvider } = require('../../src/infrastructure/adapters/workos');
const identityContract = require('./identity.contract');

const recorded = [];
const metrics = { recordWorkosCall: (...args) => recorded.push(args) };
const identity = createWorkosProvider({
  apiUrl: (process.env.WORKOS_API_URL || '').replace(/\/+$/, ''), // as server.js reads it
  apiKey: process.env.WORKOS_API_KEY,
  clientId: process.env.WORKOS_CLIENT_ID,
  metrics
});

identityContract('workos', async () => ({ identity }));
