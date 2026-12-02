// 2f-4 (P2-F1, P2-F3): the collab metrics. Counters take bounded labels; the gauges read their source at render.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createMetrics } = require('../../src/infrastructure/adapters/prometheus');

test('collab metrics: counters by bounded label, gauges read their source at render, ok series start at 0', async () => {
  const m = createMetrics({ authProvider: 'workos' });
  assert.match((await m.render()).body, /^collab_updates_total\{result="ok"\} 0$/m);
  m.collabUpdate('too_large'); m.collabPersist('error'); m.collabCasRetry(); m.collabFrozen('text');
  m.collabCompaction('compacted'); m.collabGenerationResync('compacted'); m.collabRejected('busy'); m.collabPersistBytes(5000);
  m.collabOpenSource({ count: () => 2, bytes: () => 1234 });
  const body = (await m.render()).body;
  for (const re of [/^collab_updates_total\{result="too_large"\} 1$/m, /^collab_persist_total\{result="error"\} 1$/m, /^collab_persist_cas_retries_total 1$/m,
    /^collab_frozen_total\{reason="text"\} 1$/m, /^collab_compactions_total\{result="compacted"\} 1$/m, /^collab_generation_resync_total\{kind="compacted"\} 1$/m,
    /^collab_rejected_total\{reason="busy"\} 1$/m, /^collab_persist_ydoc_bytes_count 1$/m, /^collab_open_docs 2$/m, /^collab_open_ydoc_bytes 1234$/m]) {
    assert.match(body, re);
  }
});
