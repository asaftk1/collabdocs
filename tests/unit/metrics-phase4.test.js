// Phase 4b (P4-D7b 7b-5): the db_pool_waiting gauge reads its source at scrape time; the Phase 2 metrics
// stay byte-identical (tests/unit/metrics.test.js, unchanged).
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createMetrics } = require('../../src/infrastructure/adapters/prometheus');

test('db_pool_waiting: 0 until a source is set, then the source value at each render', async () => {
  const m = createMetrics({ authProvider: 'workos' });
  assert.match((await m.render()).body, /^# HELP db_pool_waiting Requests waiting for a database connection on this replica\n# TYPE db_pool_waiting gauge\ndb_pool_waiting 0$/m);
  let waiting = 3;
  m.poolWaitingSource(() => waiting);
  assert.match((await m.render()).body, /^db_pool_waiting 3$/m);
  waiting = 0;
  assert.match((await m.render()).body, /^db_pool_waiting 0$/m);
});
