// Phase 6 AC2 (structure only; content quality is judged by a fresh reviewer): scaling-roadmap.md has
// progressive stages, each with a concrete break point, an architectural change and a rough cost (R.1-R.4),
// and every cost figure names its source or is marked as an assumption (P6-D5 S2).
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const file = path.join(__dirname, '..', '..', 'docs', 'scaling-roadmap.md');
const read = () => fs.readFileSync(file, 'utf8');
// A source: a URL, a log id (P2-E1, D2, Item 7), an ADR number, or the word "assumption".
const source = /https?:\/\/|assumption|(?<![\w-])(P\d-[A-Z]*\d+[a-z]?|D\d+b?|Item \d+|ADR \d{4})(?![\w-])/i;

function stages(text) {
  return text.split(/^(?=## Stage \d+:)/m).slice(1).map((s) => {
    const next = s.indexOf('\n## ');
    return next < 0 ? s : s.slice(0, next);
  });
}
// The text after a bold label up to the next bold label at the same bullet level, or the end of the stage.
function field(stage, label) {
  const start = stage.indexOf('- **' + label + ':**');
  if (start < 0) return null;
  const rest = stage.slice(start + label.length + 7);
  const end = rest.search(/\n- \*\*[A-Z][^*]*:\*\*/);
  return (end < 0 ? rest : rest.slice(0, end)).trim();
}

test('scaling-roadmap.md exists and has at least three stages (R.1)', () => {
  assert.ok(fs.existsSync(file), 'scaling-roadmap.md is missing');
  assert.ok(stages(read()).length >= 3, 'stages found: ' + stages(read()).length);
});

test('each stage has a break point with a number, an architectural change and a rough cost (R.2-R.4)', () => {
  for (const stage of stages(read())) {
    const name = stage.split('\n')[0];
    const breakPoint = field(stage, 'Break point');
    assert.ok(breakPoint && /\d/.test(breakPoint), name + ': no break point with a number');
    const change = field(stage, 'Architectural change');
    assert.ok(change && change.length > 0, name + ': no architectural change');
    const cost = field(stage, 'Rough cost');
    assert.ok(cost && /\$\s?\d|\d\s+units?\b/.test(cost), name + ': no rough cost in $ or units');
  }
});

test('every line with a $ figure or a cost in units names a source or says "assumption" (P6-D5)', () => {
  const lines = read().split('\n').filter((l) => /\$\s?\d|\d[\d,.]*\s+units?\b/.test(l));
  assert.ok(lines.length >= 5, 'cost lines found: ' + lines.length);
  const unsourced = lines.filter((l) => !source.test(l));
  assert.deepEqual(unsourced, []);
});
