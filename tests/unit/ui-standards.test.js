// UI look and design standards (UI-D1, UI-D2, design-standards.md): every page links the shared stylesheet,
// colour literals exist only in the :root tokens of public/app.css, and every form control in a page's
// markup has an accessible name. Text checks: a control created by a page script at run time is not seen.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const publicDir = path.join(__dirname, '..', '..', 'public');
const pages = fs.readdirSync(publicDir).filter((f) => f.endsWith('.html')).sort();
const read = (f) => fs.readFileSync(path.join(publicDir, f), 'utf8');
const colour = /#[0-9a-fA-F]{3,8}\b|\b(?:rgba?|hsla?|hwb|lab|lch|oklab|oklch|color)\(/;

test('the scan reads the five pages', () => {
  assert.deepEqual(pages, ['doc.html', 'history.html', 'index.html', 'login.html', 'share.html']);
});

test('every page links the shared stylesheet /app.css', () => {
  for (const page of pages) {
    assert.match(read(page), /<link rel="stylesheet" href="\/app\.css">/, page);
  }
});

test('no page has a colour literal in a <style> block or a style attribute', () => {
  for (const page of pages) {
    const html = read(page);
    const styles = [...html.matchAll(/<style>([\s\S]*?)<\/style>|\sstyle="([^"]*)"/g)].map((m) => m[1] || m[2]);
    for (const css of styles) {
      assert.doesNotMatch(css, colour, page);
    }
  }
});

test('app.css has colour literals only inside :root', () => {
  const css = fs.readFileSync(path.join(publicDir, 'app.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
  // UI-D7: tokens live in :root blocks only. Allowed: the top-level one, and the one inside @media (prefers-color-scheme: dark).
  const blocks = [...css.matchAll(/:root\s*\{[^}]*\}/g)];
  assert.ok(blocks.length >= 2, 'a light and a dark :root block');
  const mediaAt = css.indexOf('@media (prefers-color-scheme: dark)');
  let mediaEnd = -1;
  if (mediaAt >= 0) {
    let depth = 0;
    for (let i = css.indexOf('{', mediaAt); i < css.length; i++) {
      depth += css[i] === '{' ? 1 : css[i] === '}' ? -1 : 0;
      if (depth === 0) { mediaEnd = i; break; }
    }
  }
  const depthAt = (index) => [...css.slice(0, index)].reduce((d, c) => d + (c === '{' ? 1 : c === '}' ? -1 : 0), 0);
  for (const b of blocks) {
    const topLevel = depthAt(b.index) === 0;
    const inDark = mediaAt >= 0 && b.index > mediaAt && b.index < mediaEnd && depthAt(b.index) === 1;
    assert.ok(topLevel || inDark, 'a :root block outside the top level and the dark media query: ' + b[0].slice(0, 40));
    assert.match(b[0], colour, 'the tokens hold the colours');
  }
  assert.equal(blocks.filter((b) => depthAt(b.index) === 0).length, 1, 'one top-level :root block');
  assert.doesNotMatch(blocks.reduce((rest, b) => rest.replace(b[0], ''), css), colour);
});

test('every input, select and textarea in the markup has an accessible name', () => {
  for (const page of pages) {
    const html = read(page).replace(/<script[\s\S]*?<\/script>/g, '');
    const labelled = [...html.matchAll(/<label\b[\s\S]*?<\/label>/g)].map((m) => [m.index, m.index + m[0].length]);
    const forIds = new Set([...html.matchAll(/<label\b[^>]*\bfor="([^"]+)"/g)].map((m) => m[1]));
    for (const m of html.matchAll(/<(input|select|textarea)\b[^>]*>/g)) {
      const tag = m[0];
      const id = (tag.match(/\bid="([^"]+)"/) || [])[1];
      const named = /\baria-label="[^"]+"/.test(tag) || (id && forIds.has(id)) ||
        labelled.some(([from, to]) => m.index > from && m.index < to);
      assert.ok(named, page + ': ' + tag);
    }
  }
});
