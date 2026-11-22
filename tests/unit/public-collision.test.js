// Static files are served before the routes (P3-D3 pipeline order, approved in 3a). A file or folder in
// public/ at the path of a route would answer instead of the route (for example public/healthz, or a folder
// public/metrics, which express.static would redirect to /metrics/). This test fails if public/ ever holds
// anything at the path of a route of the app.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createApp } = require('../../src/web/app');
const { createLog } = require('../../src/infrastructure/log');
const { createMemoryStorage } = require('../fakes/memory-storage');
const { createMemoryRealtime } = require('../fakes/memory-realtime');
const { createMemoryIdentity } = require('../fakes/memory-identity');

const publicDir = path.join(__dirname, '..', '..', 'public');

function routePaths() {
  const storage = createMemoryStorage();
  const app = createApp({
    config: { instance: 'unit', staticDir: publicDir, secureCookie: false, publicOrigin: 'http://localhost:3000' },
    log: createLog({ instance: 'unit', write: () => {} }),
    metrics: { recordHttp() {}, recordLogin() {}, recordWorkosCall() {}, countError() {}, render: async () => ({}) },
    storage,
    documents: storage.documents,
    sessions: storage.sessions,
    users: storage.users,
    realtime: createMemoryRealtime(),
    identity: createMemoryIdentity()
  });
  return [...new Set(app._router.stack.filter((layer) => layer.route).map((layer) => layer.route.path))];
}

test('public/ has no file or folder at the path of any route', () => {
  const paths = routePaths();
  for (const expected of ['/healthz', '/metrics', '/metrics/prometheus', '/api/auth/login', '/api/docs']) {
    assert.ok(paths.includes(expected), 'route list read from the app: ' + expected);
  }
  const collisions = paths
    .map((routePath) => routePath.split('/:')[0]) // "/api/docs/:id" -> its fixed part "/api/docs"
    .filter((fixed) => fixed && fixed !== '/' && fs.existsSync(path.join(publicDir, fixed)));
  assert.deepEqual([...new Set(collisions)], []);
});
