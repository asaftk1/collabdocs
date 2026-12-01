// AC9 (NFR5): the combined SLA in architecture-decisions.md (section P2-D5) is computed correctly and
// its conclusion matches the chosen market's target (P2-D1).
// The checker parses the SLA table, recomputes every product from its factors, the availability (±0.01
// percentage points), the downtime per year (±0.1 h), every met/missed cell against the target in its
// column header, and the conclusion line against the chosen row and the market chosen in P2-D1.
// The second test feeds the checker deliberately broken copies of the document, so a checker that
// accepts anything cannot pass.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const HOURS_PER_YEAR = 8760;
const docPath = path.join(__dirname, '..', '..', 'docs', 'architecture-decisions.md');

function section(markdown, heading) {
  const start = markdown.indexOf('\n## ' + heading);
  assert.ok(start >= 0, 'section ' + heading + ' exists');
  const end = markdown.indexOf('\n---', start);
  return markdown.slice(start, end < 0 ? undefined : end);
}

const cells = (line) => line.split('|').slice(1, -1).map((c) => c.trim());
const plain = (s) => s.replace(/\*\*/g, '').trim();

// Returns a list of problems (empty when the SLA section is consistent).
function checkSla(markdown) {
  const problems = [];
  const market = /\*\*Choice:\*\*\s*\*\*(B2C|B2B|B2G)\*\*/.exec(section(markdown, 'P2-D1.'));
  if (!market) return ['P2-D1 does not state the chosen market as **B2C**, **B2B** or **B2G**'];
  const sla = section(markdown, 'P2-D5.');
  const lines = sla.split('\n').filter((l) => l.startsWith('|'));
  if (lines.length < 3) return ['P2-D5 has no SLA table'];
  const header = cells(lines[0]);
  const targets = header.slice(4).map((h) => {
    const m = /^(B2C|B2B|B2G)\s+([\d.]+)%\s+\(([\d.]+) h\)$/.exec(h);
    if (!m) {
      problems.push('target header not understood: ' + h);
      return null;
    }
    const target = { market: m[1], percent: Number(m[2]), hours: Number(m[3]) };
    const hours = (1 - target.percent / 100) * HOURS_PER_YEAR;
    if (Math.abs(hours - target.hours) > 0.1) problems.push(`${m[1]} header: ${target.hours} h stated, ${hours.toFixed(2)} h computed`);
    return target;
  });
  const rows = lines.slice(2).map((l) => {
    const c = cells(l);
    const factors = plain(c[1]).split('×').map((f) => Number(f.trim()));
    const product = factors.reduce((a, b) => a * b, 1);
    const percent = product * 100;
    const statedPercent = Number(plain(c[2]).replace('%', ''));
    const statedHours = Number(plain(c[3]).replace(/\s*h$/, ''));
    if (factors.some((f) => !(f > 0 && f <= 1))) problems.push(`${plain(c[0])}: a factor is not a probability: ${c[1]}`);
    if (Math.abs(percent - statedPercent) > 0.01) problems.push(`${plain(c[0])}: ${statedPercent}% stated, ${percent.toFixed(4)}% computed`);
    const hours = (1 - product) * HOURS_PER_YEAR;
    if (Math.abs(hours - statedHours) > 0.1) problems.push(`${plain(c[0])}: ${statedHours} h stated, ${hours.toFixed(2)} h computed`);
    targets.forEach((t, i) => {
      if (!t) return;
      const expected = percent >= t.percent ? 'met' : 'missed';
      if (plain(c[4 + i]) !== expected) problems.push(`${plain(c[0])} vs ${t.market}: "${plain(c[4 + i])}" stated, ${expected} computed`);
    });
    return { name: plain(c[0]), percent, statedPercent };
  });

  // The conclusion: the chosen rows against the target of the market chosen in P2-D1.
  const target = targets.find((t) => t && t.market === market[1]);
  if (!target) return [...problems, 'no column for the chosen market ' + market[1]];
  const chosen = rows.filter((r) => r.name.startsWith('Chosen'));
  if (chosen.length === 0) return [...problems, 'no row marked "Chosen"'];
  const conclusion = /\*\*Conclusion:\*\*\s*([^\n]*)/.exec(sla);
  if (!conclusion) return [...problems, 'P2-D5 has no **Conclusion:** line'];
  const says = /target is met/.test(conclusion[1]) ? 'met' : /target is (missed|not met)/.test(conclusion[1]) ? 'missed' : null;
  if (!says) problems.push('the conclusion says neither "target is met" nor "target is missed"');
  const primary = chosen[0];
  const actual = primary.percent >= target.percent ? 'met' : 'missed';
  if (says && says !== actual) problems.push(`conclusion says ${says}, but ${primary.name} ${primary.percent.toFixed(2)}% vs ${market[1]} ${target.percent}% is ${actual}`);
  const quoted = /([\d.]+)%/.exec(conclusion[1]);
  if (!quoted || Math.abs(Number(quoted[1]) - primary.statedPercent) > 1e-9) problems.push('the conclusion does not quote the chosen row\'s figure');
  if (!conclusion[1].includes(market[1]) || !conclusion[1].includes(target.percent + '%')) problems.push(`the conclusion does not name the ${market[1]} target of ${target.percent}%`);
  return problems;
}

test('AC9: the SLA table in P2-D5 recomputes, and its conclusion matches the B2C target', () => {
  const markdown = fs.readFileSync(docPath, 'utf8');
  assert.deepEqual(checkSla(markdown), []);
});

test('AC9 checker: rejects a wrong product, a wrong downtime, a wrong cell, a wrong conclusion and a changed market', () => {
  const markdown = fs.readFileSync(docPath, 'utf8');
  const broken = {
    // The chosen rows since 2e (P2-S13 F1): WorkOS + Socket.IO.
    product: markdown.replace('| 0.999 × 0.9995 × 0.999 | **99.75%**', '| 0.999 × 0.9995 × 0.999 | **99.95%**'),
    downtime: markdown.replace('**99.75%** | 21.9 h', '**99.75%** | 10.0 h'),
    cell: markdown.replace(/(\| \*\*Chosen, Redis strict:\*\* [^|]*\|[^\n]*?\| )met( \|)/, '$1missed$2'),
    conclusion: markdown.replace('so **the target is met**', 'so **the target is missed**'),
    market: markdown.replace('- **Choice:** **B2C** (individuals', '- **Choice:** **B2B** (individuals')
  };
  for (const [name, text] of Object.entries(broken)) {
    assert.notEqual(text, markdown, name + ': the mutation applied');
    assert.ok(checkSla(text).length > 0, name + ': the checker reports a problem');
  }
});
