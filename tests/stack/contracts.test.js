// Phase 3 AC3 anti-drift (P3-D4): the SAME storage contract files that test:unit runs on the in-memory
// implementation run here against the real Postgres adapter and the test stack's database. If the two
// implementations behave differently, one of the two runs fails.
// Postgres is not published to the host, so the contract runs inside the app image on the stack's network:
// the project is mounted read-only and the app service's DATABASE_URL is used.
const test = require('node:test');
const assert = require('node:assert/strict');
const { compose, up, projectDir } = require('../helpers/compose');

test('the storage contract passes against real Postgres (src/adapters/postgres.js)', { timeout: 5 * 60 * 1000 }, async () => {
  await up();
  let result;
  try {
    result = await compose([
      'run', '--rm', '--no-deps', '-T',
      '-v', projectDir + ':/work:ro',
      '-w', '/work',
      '--entrypoint', 'node',
      'app1',
      '--test', '--test-reporter=tap', 'tests/contract/postgres.run.js'
    ]);
  } catch (err) {
    assert.fail('the contract run against Postgres failed:\n' + err.message);
  }
  const summary = result.stdout.split('\n').filter((l) => /^# (tests|pass|fail)/.test(l));
  console.log('contract on postgres: ' + summary.join(', '));
  assert.match(result.stdout, /^# fail 0$/m);
  assert.match(result.stdout, /^# pass [1-9]\d*$/m);
});
