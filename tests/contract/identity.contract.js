// Contract of IdentityProvider (src/ports/identity.js), the executable definition of the interface
// (P3-D4). The same cases run on the in-memory provider (tests/unit/contracts.test.js) and on the real
// WorkOS adapter against the HTTP fake WorkOS (tests/stack/contracts.test.js), so drift fails a test.
//
// make() returns { identity }. Codes use the grammar both doubles understand (see memory-identity.js).
const { test } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');

const userCode = (profile) => 'user.' + Buffer.from(JSON.stringify(profile)).toString('base64url');
const freshEmail = () => 'contract-' + crypto.randomBytes(6).toString('hex') + '@example.test';

module.exports = function identityContract(label, make, { slow = true } = {}) {
  test(label + ': a valid code signs the user in, with a session id and the wait time', async () => {
    const { identity } = await make();
    const email = freshEmail();
    const result = await identity.exchangeCode(userCode({ email }));
    assert.equal(result.ok, true);
    assert.equal(result.user.email, email);
    assert.equal(typeof result.user.id, 'string');
    assert.ok(result.user.id.length > 0);
    assert.equal(typeof result.sessionId, 'string');
    assert.ok(result.sessionId.length > 0);
    assert.equal(typeof result.durationMs, 'number');
    assert.ok(result.durationMs >= 0);
    const again = await identity.exchangeCode(userCode({ email, attempt: 2 })); // a different code
    assert.equal(again.ok, true, 'the same person later: a new code');
    assert.equal(again.user.id, result.user.id, 'the same provider user id for the same email');
  });

  test(label + ': a code works once; a used, unknown or provider-refused (4xx) code is invalid_code', async () => {
    const { identity } = await make();
    const code = userCode({ email: freshEmail() });
    assert.equal((await identity.exchangeCode(code)).ok, true);
    for (const bad of [code, 'nonsense', 'user.not-base64-json', 'fail.400', 'fail.401']) {
      const result = await identity.exchangeCode(bad);
      assert.deepEqual({ ok: result.ok, reason: result.reason, cause: result.cause }, { ok: false, reason: 'invalid_code', cause: undefined }, bad);
      assert.equal(typeof result.durationMs, 'number');
    }
  });

  test(label + ': a 5xx or an answer without a user is unavailable, with the status as the cause', async () => {
    const { identity } = await make();
    for (const [code, status] of [['fail.500', 500], ['fail.503', 503], ['fail.200', 200]]) {
      const result = await identity.exchangeCode(code);
      assert.deepEqual({ ok: result.ok, reason: result.reason, cause: result.cause }, { ok: false, reason: 'unavailable', cause: { status } }, code);
      assert.equal(typeof result.durationMs, 'number');
    }
  });

  if (slow) {
    test(label + ': a provider slower than the 3 s timeout is unavailable, with the error as the cause', async () => {
      const { identity } = await make();
      const result = await identity.exchangeCode('slow.3500');
      assert.equal(result.ok, false);
      assert.equal(result.reason, 'unavailable');
      assert.ok(result.cause.error instanceof Error);
      assert.ok(result.durationMs >= 2900 && result.durationMs < 3500, 'about the timeout: ' + result.durationMs);
    });
  }

  test(label + ': the sign-in URL carries the state and the redirect, and names the provider', async () => {
    const { identity } = await make();
    const redirectUri = 'http://localhost:3000/api/auth/callback';
    const own = new URL(identity.authorizationUrl({ provider: undefined, state: 'a'.repeat(32), redirectUri }));
    const google = new URL(identity.authorizationUrl({ provider: 'google', state: 'b'.repeat(32), redirectUri }));
    assert.equal(own.searchParams.get('state'), 'a'.repeat(32));
    assert.equal(own.searchParams.get('redirect_uri'), redirectUri);
    assert.equal(own.searchParams.get('response_type'), 'code');
    assert.equal(google.searchParams.get('state'), 'b'.repeat(32));
    assert.notEqual(own.searchParams.get('provider'), google.searchParams.get('provider'));
    assert.equal(own.pathname, google.pathname);
  });

  test(label + ': the logout URL carries the provider session id and the return address', async () => {
    const { identity } = await make();
    const url = new URL(identity.logoutUrl('session_123', 'http://localhost:3000/login.html'));
    assert.equal(url.searchParams.get('session_id'), 'session_123');
    assert.equal(url.searchParams.get('return_to'), 'http://localhost:3000/login.html');
  });
};
