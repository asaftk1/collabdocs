// Phase 6 AC1 (structure only; content quality is judged by a fresh reviewer, P6-D3): the ADR portfolio in
// adrs/ is well formed and is a complete view of the decision log.
// 1. File names: NNNN-kebab-slug.md, numbered from 0001 with no gap (README.md is the index, not an ADR).
// 2. Headings: exactly Context, Decision, Alternatives Considered, Consequences, in that order, none empty.
// 3. Every backticked repo path cited in an ADR is tracked in the repo.
// 4. Every decision id in an ADR's "Source in the log" line is a decision heading in architecture-decisions.md.
// 5. Every Phase 0-5 and side-task decision heading is cited by an ADR or listed in the "Left out" table of
//    adrs/README.md. Phase 6 decisions are excluded (P6-D3: past decisions only).
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const root = path.join(__dirname, '..', '..');
const adrDir = path.join(root, 'adrs');
const headings = ['Context', 'Decision', 'Alternatives Considered', 'Consequences'];
// A decision id as the log writes it: P0-1, D2b, Item 7, P2-D3b, P3-A, P4-D7c, UI-D1, SRC-D1, DEL-1.
const idPattern = '(?:P\\d-[A-Z]\\d*[a-z]?|P\\d-\\d+|D\\d+b?|Item \\d+|UI-D\\d+|SRC-D\\d+|DEL-\\d+)';
const idInText = new RegExp('(?<![\\w-])(' + idPattern + ')(?![\\w-])', 'g');
// Paths named only as a rejected alternative, so they never existed.
const neverBuilt = {
  'src/adapters/memory/': 'ADR 0008, P3-D6 option 6B (rejected)'
};

const adrFiles = fs.readdirSync(adrDir).filter((f) => f !== 'README.md').sort();
const adrs = adrFiles.map((f) => ({ file: f, text: fs.readFileSync(path.join(adrDir, f), 'utf8') }));
const log = fs.readFileSync(path.join(root, 'docs', 'architecture-decisions.md'), 'utf8');
const logIds = [...log.matchAll(new RegExp('^#{2,3} (' + idPattern + ')\\.', 'gm'))].map((m) => m[1]);

function sourceIds(adr) {
  const line = adr.text.split('\n').find((l) => l.includes('Source in the log'));
  assert.ok(line, adr.file + ': no "Source in the log" line');
  return [...line.matchAll(idInText)].map((m) => m[1]);
}

test('ADR file names are NNNN-kebab-slug.md, numbered from 0001 with no gap', () => {
  assert.ok(adrFiles.length > 0, 'no ADRs');
  adrFiles.forEach((file, i) => {
    assert.match(file, /^\d{4}-[a-z0-9]+(-[a-z0-9]+)*\.md$/, 'file name off pattern: ' + file);
    assert.equal(Number(file.slice(0, 4)), i + 1, 'numbering gap or duplicate at ' + file);
  });
});

test('each ADR has exactly the four headings, in order, none empty', () => {
  for (const adr of adrs) {
    const parts = adr.text.split(/^## /m).slice(1);
    assert.deepEqual(parts.map((p) => p.split('\n')[0].trim()), headings, adr.file + ': headings');
    for (const part of parts) assert.ok(part.split('\n').slice(1).join('\n').trim().length > 0, adr.file + ': empty section ' + part.split('\n')[0]);
  }
});

test('every backticked repo path cited in an ADR is tracked in the repo', () => {
  const ls = spawnSync('git', ['ls-files'], { cwd: root, encoding: 'utf8' });
  assert.equal(ls.status, 0, ls.stderr);
  const tracked = ls.stdout.split('\n').filter(Boolean);
  const topLevel = new Set(tracked.map((f) => f.split('/')[0]));
  const exists = (p) => (p.endsWith('/') ? tracked.some((f) => f.startsWith(p)) : tracked.includes(p));
  const missing = [];
  let checked = 0;
  for (const adr of adrs) {
    for (const [, token] of adr.text.matchAll(/`([^`\s]+)`/g)) {
      // A repo path: relative, no route or URL syntax, a folder or a known extension, rooted at the repo top.
      if (/^[/.]|[:?|@[*]/.test(token)) continue;
      if (!token.includes('/') && !/\.(js|json|md|yml|yaml|sql|sh|html|css|conf)$/.test(token)) continue;
      if (!topLevel.has(token.split('/')[0]) || neverBuilt[token]) continue;
      checked++;
      if (!exists(token)) missing.push(adr.file + ': ' + token);
    }
  }
  assert.ok(checked >= 20, 'paths checked: ' + checked);
  assert.deepEqual(missing, []);
});

test('every decision id in a "Source in the log" line is a decision heading in the log', () => {
  const unknown = adrs.flatMap((adr) => sourceIds(adr).filter((id) => !logIds.includes(id)).map((id) => adr.file + ': ' + id));
  assert.deepEqual(unknown, []);
});

test('every Phase 0-5 and side-task decision is cited by an ADR or listed under "Left out"', () => {
  const readme = fs.readFileSync(path.join(adrDir, 'README.md'), 'utf8');
  const start = readme.indexOf('\n## Left out');
  assert.ok(start >= 0, 'adrs/README.md has no "Left out" section');
  const rest = readme.slice(start + 1);
  const next = rest.indexOf('\n## ');
  const rows = (next < 0 ? rest : rest.slice(0, next)).split('\n').filter((l) => /^\|/.test(l)).slice(2);
  const leftOut = rows.flatMap((row) => {
    const cells = row.split('|').slice(1, -1).map((c) => c.trim());
    assert.ok(cells.length === 2 && cells[1].length > 0, 'a "Left out" row without a reason: ' + row);
    return [...cells[0].matchAll(idInText)].map((m) => m[1]);
  });
  const cited = new Set([...adrs.flatMap(sourceIds), ...leftOut]);
  const unaccounted = logIds.filter((id) => !id.startsWith('P6-') && !cited.has(id));
  assert.ok(logIds.length >= 90, 'decision headings found: ' + logIds.length);
  assert.deepEqual(unaccounted, []);
});
