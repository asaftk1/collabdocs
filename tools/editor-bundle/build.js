// One-off build of public/vendor/editor.bundle.js. Run: cd tools/editor-bundle && npm ci && npm run build
// Not part of the app runtime or of npm test (design-standards.md rule 3, exception recorded in P2-F1 part b).
// Deterministic: the same inputs give the same bytes (tests/unit/editor-bundle.test.js checks the committed file's sha256).
const fs = require('node:fs');
const path = require('node:path');
const esbuild = require('esbuild');

const lock = require('./package-lock.json').packages;
const version = (name) => lock['node_modules/' + name].version;
const names = ['yjs', 'lib0', 'y-indexeddb', 'y-codemirror.next', '@codemirror/view', '@codemirror/state', '@codemirror/commands'];
const banner = [
  '/*! CollabDocs editor bundle. Built by tools/editor-bundle (cd tools/editor-bundle && npm ci && npm run build) with esbuild ' + version('esbuild') + '.',
  ' * Versions: ' + names.map((n) => n + ' ' + version(n)).join(', ') + '.',
  ' * Licences: yjs, lib0, y-indexeddb, y-codemirror.next, @codemirror/*: MIT. Copyright their authors; licence texts are in each package.',
  ' */'
].join('\n');

esbuild.buildSync({
  entryPoints: [path.join(__dirname, 'entry.js')],
  bundle: true,
  minify: true,
  format: 'iife',
  target: 'es2020',
  legalComments: 'none',
  banner: { js: banner },
  outfile: path.join(__dirname, '..', '..', 'public', 'vendor', 'editor.bundle.js')
});
const out = fs.readFileSync(path.join(__dirname, '..', '..', 'public', 'vendor', 'editor.bundle.js'));
console.log('editor.bundle.js', out.length, 'bytes');
