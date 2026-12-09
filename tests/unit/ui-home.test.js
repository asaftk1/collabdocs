// Home page redesign (UI-D5): the text helpers of public/relative-date.js, and the markup rules of public/index.html.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { formatEdited, countLabel } = require('../../public/relative-date');

const publicDir = path.join(__dirname, '..', '..', 'public');
const html = fs.readFileSync(path.join(publicDir, 'index.html'), 'utf8');
const now = new Date(2026, 10, 25, 9, 0, 0); // 25 Nov 2026, local time

test('formatEdited: today, yesterday, N days, then a date', () => {
  const at = (y, m, d, h = 23) => new Date(y, m, d, h, 59).toISOString();
  assert.equal(formatEdited(at(2026, 10, 25, 0), now), 'Edited today');
  assert.equal(formatEdited(at(2026, 10, 24), now), 'Edited yesterday', 'calendar days, not 24 h blocks');
  assert.equal(formatEdited(at(2026, 10, 22), now), 'Edited 3 days ago');
  assert.equal(formatEdited(at(2026, 10, 18), now), 'Edited 7 days ago');
  assert.equal(formatEdited(at(2026, 10, 17), now), 'Edited Nov 17', 'older than 7 days');
  assert.equal(formatEdited(at(2025, 10, 18), now), 'Edited Nov 18, 2025', 'other year shows the year');
  assert.equal(formatEdited(at(2026, 10, 26), now), 'Edited today', 'future date (clock skew)');
  assert.equal(formatEdited('not a date', now), '');
});

test('countLabel handles the singular', () => {
  assert.deepEqual([0, 1, 4].map(countLabel), ['0 documents', '1 document', '4 documents']);
});

test('home page: landmarks, one primary button, labelled controls, helper loaded', () => {
  assert.match(html, /<body class="home">/);
  assert.match(html, /<script src="\/relative-date\.js"><\/script>/);
  for (const tag of ['<header', '<main', '<h1>Your documents</h1>']) assert.ok(html.includes(tag), tag);
  assert.match(html, /id="search"[^>]*aria-label="Search documents"[^>]*placeholder="Search documents"|id="search"[^>]*placeholder="Search documents"[^>]*aria-label="Search documents"/);
  assert.match(html, /<select id="sort"[^>]*aria-label="Sort documents"/);
  assert.match(html, /<option value="edited">Last edited<\/option>\s*<option value="title">Title \(A-Z\)<\/option>/);
  // only #newDoc (the header button) and the empty-state button are "new document" buttons; the empty state shows one at a time
  assert.match(html, /id="newDoc" class="button-primary[ "]/);
  assert.match(html, /Create your first document/);
  assert.match(html, /No documents match your search\./);
  assert.match(html, /Clear search/);
  assert.equal((html.match(/skeleton/g) || []).length >= 1, true);
});

test('home page rules are scoped under .home and use only two font weights', () => {
  const css = fs.readFileSync(path.join(publicDir, 'app.css'), 'utf8');
  const home = css.slice(css.indexOf('/* home page'), css.indexOf('/* editor page'));
  assert.ok(home.length > 100, 'the home block exists at the end of app.css');
  const selectors = [...home.replace(/\/\*[\s\S]*?\*\//g, '').matchAll(/(?:^|\})\s*([^{}@][^{}]*)\{/g)].map((m) => m[1].trim());
  for (const s of selectors.filter((x) => !x.startsWith('@'))) for (const part of s.split(',')) assert.match(part.trim(), /^(?:body\.home|\.home|\.home-)/, 'unscoped: ' + part);
  const weights = [...new Set([...home.matchAll(/font-weight:\s*(\d+)/g)].map((m) => m[1]))];
  assert.ok(weights.includes('500') && weights.every((w) => w === '400' || w === '500'), weights.join());
});
