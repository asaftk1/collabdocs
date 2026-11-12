// Phase 2a: login.html return path (security review of 2a): only same-origin targets are followed.
// The page's inline script runs in a vm with a minimal fake DOM; nextPath() is the function under test.
const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
const path = require('node:path');

const html = fs.readFileSync(path.join(__dirname, '..', '..', 'public', 'login.html'), 'utf8');
const script = html.match(/<script>([\s\S]*?)<\/script>/)[1];

function nextPathFor(search) {
  const element = () => ({ textContent: '', value: '', addEventListener() {}, reportValidity: () => true });
  const context = {
    document: { getElementById: element },
    location: { search, origin: 'http://localhost:3000' },
    URL,
    URLSearchParams,
    fetch: async () => { throw new Error('no network in this test'); }
  };
  vm.createContext(context);
  vm.runInContext(script, context);
  return vm.runInContext('nextPath()', context);
}

test('same-origin return paths are kept, with their query', () => {
  assert.equal(nextPathFor(''), '/');
  assert.equal(nextPathFor('?next=' + encodeURIComponent('/doc.html?id=abc')), '/doc.html?id=abc');
  assert.equal(nextPathFor('?next=%2F'), '/');
});

test('anything that would leave the site falls back to "/"', () => {
  const attacks = [
    'https://evil.example/',
    '//evil.example/',
    '/\\evil.example',
    '/\t/evil.example',
    '\\\\evil.example',
    'javascript:alert(1)',
    'http://localhost:3001/'
  ];
  for (const target of attacks) {
    assert.equal(nextPathFor('?next=' + encodeURIComponent(target)), '/', JSON.stringify(target));
  }
});
