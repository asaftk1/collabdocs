// Sign-in page redesign (UI-D8): markup, scoping and the unchanged page script of public/login.html.
// The script's behaviour is covered by tests/api/ui-login.test.js; here it is pinned by content hash.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const publicDir = path.join(__dirname, '..', '..', 'public');
const html = fs.readFileSync(path.join(publicDir, 'login.html'), 'utf8');
const css = fs.readFileSync(path.join(publicDir, 'app.css'), 'utf8');
const markup = html.replace(/<script[\s\S]*?<\/script>/g, '');

test('login: the page script is unchanged (sha256 of the pre-redesign script)', () => {
  const scripts = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)];
  assert.equal(scripts.length, 1, 'exactly one bare script');
  assert.equal(crypto.createHash('sha256').update(scripts[0][1]).digest('hex'), 'f9a4288b680bdf17ac66ca28933dbc84d0dc90fa7b1d577472bab51cb2e9757f');
});

test('login: ids, hrefs and elements of both buttons are unchanged; one primary button', () => {
  assert.match(markup, /<a id="signin" class="login-btn button-primary" href="\/api\/auth\/login">Sign in or create an account<\/a>/);
  assert.match(markup, /<a id="google" class="login-btn" href="\/api\/auth\/login\?provider=google">Continue with Google<\/a>/);
  assert.equal((markup.match(/button-primary/g) || []).length, 1);
  assert.doesNotMatch(markup, /<button|type="submit"|type="password"|<img/, 'no other control, no password field, no hand-drawn logo image');
});

test('login: body class, landmark, one h1, message above the buttons with its role', () => {
  assert.match(markup, /<body class="login">/);
  assert.match(markup, /<main class="login-card">[\s\S]*<\/main>/);
  assert.equal((markup.match(/<h1>/g) || []).length, 1);
  assert.match(markup, /<h1>Welcome to CollabDocs<\/h1>/);
  assert.match(markup, /Write documents together, in real time\./);
  assert.match(markup, /<div id="message" role="alert"><\/div>/);
  assert.ok(markup.indexOf('id="message"') < markup.indexOf('id="signin"'), 'message is above the buttons');
  assert.match(markup, /<link rel="stylesheet" href="\/app\.css">/);
  assert.doesNotMatch(markup, /style=|page-narrow|class="actions"/);
});

test('login: the feature list is a ul with three rows and decorative icons', () => {
  const list = markup.match(/<ul class="login-features">([\s\S]*?)<\/ul>/)[1];
  const rows = [...list.matchAll(/<li>([\s\S]*?)<\/li>/g)].map((m) => m[1]);
  assert.deepEqual(rows.map((r) => r.match(/<span>([^<]*)<\/span>/)[1]),
    ['Edit together with live updates', 'Share a document with people you choose', 'Review changes in the version history']);
  for (const r of rows) assert.match(r, /<svg[^>]*aria-hidden="true"/);
  assert.match(markup, /<span class="login-logo" aria-hidden="true"><svg/);
});

test('login rules are scoped under .login and use only font weights 400 and 500', () => {
  const block = css.slice(css.indexOf('/* sign-in page'));
  assert.ok(block.length > 500, 'the sign-in block is at the end of app.css');
  const stripped = block.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\{[^{}]*\}/g, ';;').replace(/@media[^{;]*\{/g, '');
  const selectors = stripped.split(';;').map((x) => x.replace(/\}/g, '').trim()).filter(Boolean);
  assert.ok(selectors.length > 15);
  for (const s of selectors) for (const part of s.split(',')) assert.match(part.trim(), /^(?:body\.login|\.login)\b/, 'unscoped: ' + part);
  const weights = [...new Set([...block.matchAll(/font-weight:\s*(\d+)/g)].map((m) => m[1]))];
  assert.ok(weights.includes('500') && weights.every((w) => w === '400' || w === '500'), weights.join());
  assert.doesNotMatch(block, /box-shadow/, 'no shadow on the card');
});
