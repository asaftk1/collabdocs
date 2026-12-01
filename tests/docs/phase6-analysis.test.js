// Phase 6 AC3 (structure only; content quality is judged by a fresh reviewer): phase6-analysis.md covers
// every item of the approved coverage checklist (1.1-5.4) with its own heading, cites only repo paths that
// are tracked, holds the code-level diagram (1.5, P6-D4), and every trigger of Analyses 2-4 points to a
// roadmap stage or a named metric (R.5).
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const root = path.join(__dirname, '..', '..');
const file = path.join(root, 'docs', 'phase6-analysis.md');
const read = () => fs.readFileSync(file, 'utf8');
// The approved checklist: items per analysis (phase6-plan.md section 5).
const checklist = { 1: 5, 2: 9, 3: 10, 4: 8, 5: 4 };
const expected = Object.entries(checklist).flatMap(([a, n]) => Array.from({ length: n }, (_, i) => a + '.' + (i + 1)));
// A roadmap stage, or a metric the code or the load report names.
const stageOrMetric = /Stage [1-4]\b|\b(MVP|10K|100K|1M)\b|doc_save_conflicts_total|db_pool_waiting|app_errors_total|http_request_duration_seconds|ws_connections|read p95|write p95|\bCPU\b|full run|npm test/;

function section(text, id) {
  const start = text.search(new RegExp('^### ' + id.replace('.', '\\.') + ' ', 'm'));
  if (start < 0) return null;
  const rest = text.slice(start);
  const bodyStart = rest.indexOf('\n') + 1;
  const end = rest.slice(bodyStart).search(/^#{2,3} /m);
  return end < 0 ? rest : rest.slice(0, bodyStart + end);
}

test('phase6-analysis.md has exactly one heading per checklist item 1.1-5.4, in order (AC3)', () => {
  assert.ok(fs.existsSync(file), 'phase6-analysis.md is missing');
  const found = [...read().matchAll(/^### (\d+\.\d+) /gm)].map((m) => m[1]);
  assert.deepEqual(found, expected);
  for (const id of expected) assert.ok(section(read(), id).split('\n').slice(1).join('\n').trim().length > 0, id + ' is empty');
});

test('every backticked repo path in phase6-analysis.md is tracked in the repo', () => {
  const ls = spawnSync('git', ['ls-files'], { cwd: root, encoding: 'utf8' });
  assert.equal(ls.status, 0, ls.stderr);
  const tracked = ls.stdout.split('\n').filter(Boolean);
  const topLevel = new Set(tracked.map((f) => f.split('/')[0]));
  const exists = (p) => (p.endsWith('/') ? tracked.some((f) => f.startsWith(p)) : tracked.includes(p));
  const missing = [];
  let checked = 0;
  for (const [, token] of read().matchAll(/`([^`\s]+)`/g)) {
    // Same rule as tests/docs/phase6-adrs.test.js: relative, no route or URL syntax, rooted at the repo top.
    if (/^[/.]|[:?|@[*{]/.test(token)) continue;
    if (!token.includes('/') && !/\.(js|json|md|yml|yaml|sql|sh|html|css|conf)$/.test(token)) continue;
    if (!topLevel.has(token.split('/')[0])) continue;
    checked++;
    if (!exists(token)) missing.push(token);
  }
  assert.ok(checked >= 30, 'paths checked: ' + checked);
  assert.deepEqual(missing, []);
});

test('section 1.5 holds the code-level diagram as a Mermaid block (P6-D4)', () => {
  const s = section(read(), '1.5');
  assert.ok(s && /```mermaid\n[\s\S]*?flowchart[\s\S]*?```/.test(s), 'no Mermaid flowchart in 1.5');
  assert.match(s, /tests\/unit\/layers\.test\.js/, '1.5 does not name the import matrix it is generated from');
});

test('every trigger of Analyses 2-4 names a roadmap stage or a named metric (R.5)', () => {
  const text = read();
  for (const id of ['2.9', '3.9', '4.8']) {
    const triggers = section(text, id).split('\n').filter((l) => l.startsWith('- **Trigger:**'));
    assert.ok(triggers.length > 0, id + ' has no "- **Trigger:**" line');
    for (const line of triggers) assert.match(line, stageOrMetric, id + ': ' + line);
  }
  const start = text.indexOf('\n## Analysis 2.');
  const end = text.indexOf('\n## Analysis 5.');
  const all = text.slice(start, end).split('\n').filter((l) => l.startsWith('- **Trigger:**'));
  assert.ok(all.length >= 6, 'triggers found in Analyses 2-4: ' + all.length);
});
