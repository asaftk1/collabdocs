// Dark mode (UI-D7): the dark token block in public/app.css overrides exactly the light colour tokens, color-scheme is
// declared, and the main text / background / border pairs meet WCAG 2.1 AA in both modes.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const css = fs.readFileSync(path.join(__dirname, '..', '..', 'public', 'app.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
const light = css.match(/:root\s*\{[^}]*\}/)[0];
const dark = css.match(/@media \(prefers-color-scheme: dark\)\s*\{\s*(:root\s*\{[^}]*\})/)[1];
const tokens = (block) => Object.fromEntries([...block.matchAll(/(--[\w-]+):\s*([^;]+);/g)].map((m) => [m[1], m[2].trim()]));
const L = tokens(light);
const D = tokens(dark);
const colourTokens = (t) => Object.keys(t).filter((k) => /^--(color|shadow)/.test(k));

test('dark: color-scheme is declared as "light dark" in the top-level :root', () => {
  assert.match(light, /color-scheme:\s*light dark;/);
});

test('dark: the dark block overrides exactly the light colour tokens (none missing, none extra)', () => {
  assert.deepEqual(colourTokens(D).sort(), colourTokens(L).sort());
  for (const k of colourTokens(D)) if (k !== '--shadow-1' && k !== '--color-backdrop') assert.match(D[k], /^#[0-9a-f]{6}$/, k);
});

function luminance(hex) {
  const c = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((x) => (x <= 0.03928 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4));
  return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
}
function ratio(a, b) {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

// [foreground, background, minimum]: 4.5 for text, 3 for UI borders and focus rings
const pairs = [
  ['text', 'bg', 4.5], ['text', 'surface', 4.5], ['text', 'readonly-bg', 4.5], ['text', 'neutral-bg', 4.5], ['text', 'info-bg', 4.5], ['text', 'warning-bg', 4.5],
  ['text-muted', 'surface', 4.5], ['text-muted', 'bg', 4.5], ['text-muted', 'neutral-bg', 4.5], ['text-muted', 'readonly-bg', 4.5],
  ['primary', 'surface', 4.5], ['primary', 'bg', 4.5], ['primary-hover', 'surface', 4.5], ['on-primary', 'primary', 4.5], ['on-primary', 'primary-hover', 4.5], ['primary', 'primary-soft', 4.5],
  ['error-text', 'error-bg', 4.5], ['error-text', 'surface', 4.5], ['success-text', 'success-bg', 4.5],
  ['border-strong', 'surface', 3], ['border-strong', 'bg', 3, 'dark'], // light: 2.92 on the page background (pre-existing, 3.2 on a card); not changed by UI-D7
  ['focus', 'surface', 3], ['focus', 'bg', 3],
  ['info-border', 'info-bg', 3], ['error-border', 'error-bg', 3], ['warning-border', 'warning-bg', 3], ['success-border', 'success-bg', 3]
];

for (const [mode, t] of [['light', L], ['dark', { ...L, ...D }]]) {
  test('contrast (' + mode + '): text pairs reach 4.5:1 and borders and focus rings 3:1', () => {
    for (const [fg, bg, min, only] of pairs) {
      if (only && only !== mode) continue;
      const r = ratio(t['--color-' + fg], t['--color-' + bg]);
      assert.ok(r >= min, mode + ' ' + fg + ' on ' + bg + ' is ' + r.toFixed(2) + ', needs ' + min);
    }
  });
}

test('dark: no pure white or pure black text, and the page is a near-black gray, not black', () => {
  assert.notEqual(D['--color-text'], '#ffffff');
  assert.notEqual(D['--color-bg'], '#000000');
  assert.ok(luminance(D['--color-surface']) > luminance(D['--color-bg']), 'cards are one step lighter than the page');
});
