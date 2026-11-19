// Phase 4 AC6, NFR3: the domain test suite runs in milliseconds. It is run here in its own process and must
// finish in under 1 s, process start included (generous, so timing noise does not make it flaky).
const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const domainTests = ['domain-document.test.js', 'domain-access.test.js', 'domain-values.test.js'].map((f) => path.join(__dirname, f));

test('NFR3: the domain test files finish in under 1 s', () => {
  const start = performance.now();
  const run = spawnSync(process.execPath, ['--test', '--test-reporter=dot', ...domainTests], { encoding: 'utf8' });
  const ms = performance.now() - start;
  assert.equal(run.status, 0, run.stdout + run.stderr);
  assert.ok(ms < 1000, 'domain suite took ' + Math.round(ms) + ' ms');
});
