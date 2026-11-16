// Opt-in test against a real WorkOS staging environment (P2-E3, sub-phase 2e-1).
// Run with `npm run test:workos`. It needs WORKOS_API_KEY and WORKOS_CLIENT_ID in .env (never
// committed); without them every test is skipped, so a clean checkout is not affected.
// Checks:
//   P2-E4: the localhost callback URIs registered in the dashboard are accepted by WorkOS, and an
//          unregistered one is not (so the check can fail).
//   P2-E7 (a): a user imported with a hash produced by our custom auth (P2-D2) can log in with the
//          original password, and a wrong password is rejected.
//          HISTORICAL since 2e-3 (P2-E13, W4): there is no import any more; the check is kept, with
//          scripts/workos-hash.js, until the architect decides to remove both.
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { promisify } = require('node:util');
const { toWorkosPhc } = require('../../scripts/workos-hash');

const API = process.env.WORKOS_API_URL || 'https://api.workos.com';
const apiKey = process.env.WORKOS_API_KEY;
const clientId = process.env.WORKOS_CLIENT_ID;
const skip = !apiKey || !clientId ? 'WORKOS_API_KEY and WORKOS_CLIENT_ID are not set' : false;

// The same algorithm and parameters as hashPassword in server.js (P2-D2), so the imported hash is
// exactly what an existing user has in the users table.
const scrypt = promisify(crypto.scrypt);
async function customAuthHash(password) {
  const salt = crypto.randomBytes(16);
  const key = await scrypt(password, salt, 64, { N: 16384, r: 8, p: 1 });
  return ['scrypt', 16384, 8, 1, salt.toString('base64'), key.toString('base64')].join('$');
}

async function api(method, path, body) {
  const res = await fetch(API + path, {
    method,
    headers: { Authorization: 'Bearer ' + apiKey, 'Content-Type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined
  });
  const text = await res.text();
  let json = null;
  try {
    json = JSON.parse(text);
  } catch {}
  return { status: res.status, json, text };
}

function authorizeUrl(redirectUri) {
  const q = new URLSearchParams({
    response_type: 'code',
    client_id: clientId,
    redirect_uri: redirectUri,
    provider: 'authkit',
    state: crypto.randomBytes(8).toString('hex')
  });
  return API + '/user_management/authorize?' + q;
}

// Only the first response is read (no redirects followed): WorkOS either sends the browser on to the
// hosted sign-in page, or answers with an error.
async function authorize(redirectUri) {
  const res = await fetch(authorizeUrl(redirectUri), { redirect: 'manual' });
  return { status: res.status, location: res.headers.get('location') || '', body: res.status >= 400 ? await res.text() : '' };
}

test('P2-E4: registered localhost callback URIs are accepted, an unregistered one is not', { skip }, async () => {
  const accepted = [
    'http://localhost:3000/api/auth/callback', // dev stack, default URI
    'http://localhost:3180/api/auth/callback' // test stack, through the localhost:* wildcard
  ];
  // WorkOS answers an unregistered URI with a redirect to its "redirect-uri-invalid" page (observed
  // on 2026-11-16), not with an HTTP error.
  const invalidPage = (location) => /\/redirect-uri-invalid(\?|$)/.test(location);
  for (const uri of accepted) {
    const r = await authorize(uri);
    console.log('# authorize', uri, '->', r.status, r.location.split('?')[0]);
    assert.ok(r.status >= 300 && r.status < 400, uri + ' should redirect to the sign-in page, got ' + r.status + ' ' + r.body);
    assert.ok(!invalidPage(r.location), uri + ' was refused: ' + r.location.split('?')[0]);
  }
  const unregistered = 'http://localhost:3000/not-registered';
  const r = await authorize(unregistered);
  console.log('# authorize', unregistered, '->', r.status, r.location.split('?')[0], r.body.slice(0, 120));
  assert.ok(r.status >= 400 || invalidPage(r.location), 'an unregistered redirect URI must be refused');
});

test('P2-E7 (a): a user imported with a custom-auth scrypt hash logs in with the original password', { skip }, async () => {
  // Not example.com: the staging environment routes that domain to a seeded test SSO connection
  // ("sso_required", observed on 2026-11-16).
  const email = `collabdocs-2e1-${crypto.randomBytes(6).toString('hex')}@example.net`;
  // A legacy-style password: 8 lowercase characters, valid under P2-D2, below the WorkOS policy
  // (10 characters, complexity 3). Existing users may have passwords like this.
  const password = 'legacypw';
  const phc = toWorkosPhc(await customAuthHash(password));

  const created = await api('POST', '/user_management/users', {
    email,
    password_hash: phc,
    password_hash_type: 'scrypt',
    email_verified: true
  });
  assert.equal(created.status, 201, 'create user: ' + created.text);
  const userId = created.json.id;
  try {
    const login = (pw) =>
      api('POST', '/user_management/authenticate', {
        client_id: clientId,
        client_secret: apiKey,
        grant_type: 'password',
        email,
        password: pw
      });

    const ok = await login(password);
    console.log('# correct password ->', ok.status, ok.json && (ok.json.code || ok.json.error || 'user ' + (ok.json.user && ok.json.user.id)));
    assert.equal(ok.status, 200, 'login with the original password: ' + ok.text);
    assert.equal(ok.json.user.id, userId);

    const bad = await login(password + 'x');
    console.log('# wrong password ->', bad.status, bad.json && (bad.json.code || bad.json.error));
    assert.ok(bad.status >= 400 && bad.status < 500, 'a wrong password must be rejected, got ' + bad.status);
  } finally {
    const del = await api('DELETE', '/user_management/users/' + userId);
    console.log('# cleanup: delete test user ->', del.status);
  }
});
