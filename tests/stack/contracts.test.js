// Phase 3 AC3 anti-drift (P3-D4): the SAME contract files that test:unit runs on the in-memory
// implementations run here against the real adapters: storage against the test stack's Postgres, the
// identity provider (src/adapters/workos.js) against the stack's HTTP fake WorkOS. If an in-memory
// implementation and its real adapter behave differently, one of the runs fails.
// Neither Postgres nor the fake WorkOS is published to the host, so the contracts run inside the app image on
// the stack's network: the project is mounted read-only and the app service's environment is used.
const test = require('node:test');
const assert = require('node:assert/strict');
const { compose, up, projectDir } = require('../helpers/compose');

async function runInApp(file, label) {
  await up();
  let result;
  try {
    result = await compose([
      'run', '--rm', '--no-deps', '-T',
      '-v', projectDir + ':/work:ro',
      '-w', '/work',
      '--entrypoint', 'node',
      'app1',
      '--test', '--test-reporter=tap', file
    ]);
  } catch (err) {
    assert.fail('the contract run against ' + label + ' failed:\n' + err.message);
  }
  const summary = result.stdout.split('\n').filter((l) => /^# (tests|pass|fail)/.test(l));
  console.log('contract on ' + label + ': ' + summary.join(', '));
  assert.match(result.stdout, /^# fail 0$/m);
  assert.match(result.stdout, /^# pass [1-9]\d*$/m);
}

test('the storage contract passes against real Postgres (src/adapters/postgres.js)', { timeout: 5 * 60 * 1000 }, async () => {
  await runInApp('tests/contract/postgres.run.js', 'postgres');
});

test('the identity contract passes against the real WorkOS adapter and the HTTP fake WorkOS', { timeout: 5 * 60 * 1000 }, async () => {
  await runInApp('tests/contract/workos.run.js', 'fake workos');
});
