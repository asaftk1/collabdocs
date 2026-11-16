// The sign-in page login.html (fake DOM, the page's inline script runs in a vm): same-origin return path
// only (security review of 2a), the return path is passed on to /api/auth/login (P2-S11 finding 1), and
// the callback's error reasons are shown as text (finding 4).
const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
const path = require('node:path');
const { entry } = require('../helpers/http');

const scriptOf = (file) =>
  fs.readFileSync(path.join(__dirname, '..', '..', 'public', file), 'utf8').match(/<script>([\s\S]*?)<\/script>/)[1];

function load(file, search) {
  const elements = new Map();
  const element = (id) => {
    if (!elements.has(id)) {
      const attrs = { href: id === 'google' ? '/api/auth/login?provider=google' : '/api/auth/login' };
      elements.set(id, {
        textContent: '',
        value: '',
        addEventListener() {},
        reportValidity: () => true,
        getAttribute: (name) => attrs[name],
        setAttribute: (name, value) => {
          attrs[name] = value;
        }
      });
    }
    return elements.get(id);
  };
  const context = {
    document: { getElementById: element },
    location: { search, origin: 'http://localhost:3000' },
    URL,
    URLSearchParams,
    fetch: async () => {
      throw new Error('no network in this test');
    }
  };
  vm.createContext(context);
  vm.runInContext(scriptOf(file), context);
  return { context, element };
}

const attacks = [
  'https://evil.example/',
  '//evil.example/',
  '/\\evil.example',
  '/\t/evil.example',
  '\\\\evil.example',
  'javascript:alert(1)',
  'http://localhost:3001/'
];

for (const file of ['login.html']) {
  test(file + ': same-origin return paths are kept, with their query', () => {
    const nextPath = (search) => vm.runInContext('nextPath()', load(file, search).context);
    assert.equal(nextPath(''), '/');
    assert.equal(nextPath('?next=' + encodeURIComponent('/doc.html?id=abc')), '/doc.html?id=abc');
    assert.equal(nextPath('?next=%2F'), '/');
  });

  test(file + ': anything that would leave the site falls back to "/"', () => {
    for (const target of attacks) {
      const { context } = load(file, '?next=' + encodeURIComponent(target));
      assert.equal(vm.runInContext('nextPath()', context), '/', JSON.stringify(target));
    }
  });
}

test('login.html: both sign-in links carry the return path to /api/auth/login (C12)', () => {
  const { element } = load('login.html', '?next=' + encodeURIComponent('/doc.html?id=abc'));
  assert.equal(element('signin').getAttribute('href'), '/api/auth/login?next=%2Fdoc.html%3Fid%3Dabc');
  assert.equal(element('google').getAttribute('href'), '/api/auth/login?provider=google&next=%2Fdoc.html%3Fid%3Dabc');
  const plain = load('login.html', '');
  assert.equal(plain.element('signin').getAttribute('href'), '/api/auth/login');
});

test('login.html: the callback\'s error reasons are shown as text; unknown reasons get a generic message', () => {
  for (const reason of ['cancelled', 'invalid_state', 'invalid_code', 'unavailable', 'account_conflict', 'unsupported_email']) {
    const { element } = load('login.html', '?error=' + reason);
    assert.ok(element('message').textContent.length > 10, reason);
  }
  // Finding 5 (approved 2026-11-16): the conflict message tells the user how to sign in to the account.
  const conflict = load('login.html', '?error=account_conflict').element('message').textContent;
  assert.match(conflict, /Continue with Google/);
  assert.match(conflict, /code WorkOS emails you/);
  const { element } = load('login.html', '?error=' + encodeURIComponent('<img src=x onerror=alert(1)>'));
  assert.equal(element('message').textContent, 'The sign-in failed. Please try again.');
  assert.equal(load('login.html', '').element('message').textContent, '');
});

test('the server serves the WorkOS sign-in page at /login.html', async () => {
  const html = await (await fetch(entry + '/login.html')).text();
  assert.match(html, /Continue with Google/);
  assert.doesNotMatch(html, /type="password"/, 'no password field: passwords are entered at WorkOS only');
});
