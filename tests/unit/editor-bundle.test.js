// T-U6 and T-U7 (2f-5, P2-F1 part b, AC-F11, AC-F14): the vendored editor bundle is the one that was reviewed, stays within its
// budget and carries the locked yjs; and the glue that builds the editor gives it an accessible name, no Tab binding and no
// colour literal. Rebuild: cd tools/editor-bundle && npm ci && npm run build, then update BUNDLE_SHA256 here.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..', '..');
const bundlePath = path.join(root, 'public', 'vendor', 'editor.bundle.js');
const BUNDLE_SHA256 = 'a2dad2e460b3c350186d440415989e4ecc5c6dfb4083c2e175126ea622bca12d';
const BUDGET_BYTES = 600 * 1024; // approved after spike S2 (built size 374.7 KB)

test('T-U6: the committed bundle matches its checksum', () => {
  const bytes = fs.readFileSync(bundlePath);
  assert.equal(crypto.createHash('sha256').update(bytes).digest('hex'), BUNDLE_SHA256, 'rebuilt without updating the checksum, or edited by hand');
});

test('T-U6: the bundle stays within its 600 KB budget (the real size is printed)', () => {
  const size = fs.statSync(bundlePath).size;
  console.log('editor.bundle.js: ' + size + ' bytes (' + (size / 1024).toFixed(1) + ' KB) of ' + BUDGET_BYTES + ' bytes');
  assert.ok(size <= BUDGET_BYTES, size + ' bytes');
});

test('T-U6: the bundled yjs equals the locked yjs (the app and the bundle build)', () => {
  const header = fs.readFileSync(bundlePath, 'utf8').slice(0, 1200);
  const bundled = header.match(/yjs (\d+\.\d+\.\d+)/)[1];
  const lockOf = (file) => require(file).packages['node_modules/yjs'].version;
  assert.equal(bundled, lockOf(path.join(root, 'package-lock.json')), 'package-lock.json');
  assert.equal(bundled, lockOf(path.join(root, 'tools', 'editor-bundle', 'package-lock.json')), 'tools/editor-bundle/package-lock.json');
  assert.equal(require(path.join(root, 'package.json')).dependencies.yjs, bundled, 'package.json pins it exactly');
});

test('T-U7: the editor glue has an accessible name, no Tab binding and no colour literal', () => {
  const entry = fs.readFileSync(path.join(root, 'tools', 'editor-bundle', 'entry.js'), 'utf8');
  const code = entry.replace(/\/\/.*$/gm, '');
  assert.match(code, /'aria-label': label \|\| 'Document text'/, 'an accessible name, "Document text" by default');
  assert.doesNotMatch(code, /indentWithTab|insertTab|['"]Tab['"]|\bTab:/, 'no Tab binding: Tab leaves the editor (WCAG 2.1.2)');
  assert.doesNotMatch(code, /#[0-9a-fA-F]{3,8}\b|\b(?:rgba?|hsla?|hwb|lab|lch|oklab|oklch|color)\(/, 'colours come from the tokens of app.css');
  assert.match(code, /var\(--color-focus\)/, 'the focus ring uses the token');
  assert.match(code, /EditorView\.lineWrapping/, 'lines wrap: no sideways scroll at 360 px');
  assert.match(code, /readOnly/, 'a read-only mode exists for a Viewer');
  const page = fs.readFileSync(path.join(root, 'public', 'doc.html'), 'utf8');
  assert.match(page, /label: 'Document text'/, 'the page passes the accessible name');
  assert.match(page, /<script src="\/vendor\/editor\.bundle\.js"><\/script>/, 'the page loads the one same-origin bundle');
});
