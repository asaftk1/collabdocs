// The WorkOS adapter (src/infrastructure/adapters/workos.js) on its own, with an injected fetch (no network, NFR1).
// It must turn each kind of answer into the IdentityProvider result, record workos_request_duration_seconds
// with the Phase 2 outcome labels, return its wait time, and stay out of the request: it writes no log line
// and never touches the request or response (the handler logs with the request ID and does the P2-E2 sum).
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createWorkosProvider } = require('../../src/infrastructure/adapters/workos');

const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
const accessToken = (claims) => [b64({ alg: 'none' }), b64(claims), 'sig'].join('.');

function adapter(answer, { delayMs = 0 } = {}) {
  const recorded = [];
  const requests = [];
  const fetchImpl = async (url, options) => {
    requests.push({ url, options });
    await new Promise((r) => setTimeout(r, delayMs));
    return answer();
  };
  const identity = createWorkosProvider({
    apiUrl: 'https://api.workos.test',
    apiKey: 'sk_test_unit',
    clientId: 'client_unit',
    metrics: { recordWorkosCall: (...args) => recorded.push(args) },
    fetchImpl
  });
  return { identity, recorded, requests };
}

// Captures every console call while fn runs (the app's logger writes through console.log). Direct writes
// to process.stdout/stderr are covered by the source check at the end (the test runner also uses stdout).
async function silent(fn) {
  const written = [];
  const methods = ['log', 'info', 'warn', 'error', 'debug'];
  const saved = methods.map((m) => console[m]);
  for (const m of methods) {
    console[m] = (...args) => written.push(args.join(' '));
  }
  try {
    return { result: await fn(), written };
  } finally {
    methods.forEach((m, i) => (console[m] = saved[i]));
  }
}

const json = (status, body) => () => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

test('success: the user, the WorkOS session id from the access token, the wait time, outcome 2xx', async () => {
  const user = { id: 'user_1', email: 'A@Example.test' };
  const { identity, recorded, requests } = adapter(json(200, { user, access_token: accessToken({ sid: 'session_9' }) }), { delayMs: 20 });
  const { result, written } = await silent(() => identity.exchangeCode('code_1'));
  assert.deepEqual({ ...result, durationMs: undefined }, { ok: true, user, sessionId: 'session_9', durationMs: undefined });
  assert.ok(result.durationMs >= 15, 'the wait is measured: ' + result.durationMs);
  assert.deepEqual(recorded.map((r) => r.slice(0, 2)), [['authenticate', '2xx']]);
  assert.ok(Math.abs(recorded[0][2] * 1000 - result.durationMs) < 0.001, 'the metric and the returned wait are the same span');
  assert.deepEqual(written, [], 'the adapter writes no log line');
  assert.equal(requests[0].url, 'https://api.workos.test/user_management/authenticate');
  assert.deepEqual(JSON.parse(requests[0].options.body), {
    client_id: 'client_unit', client_secret: 'sk_test_unit', grant_type: 'authorization_code', code: 'code_1'
  });
  assert.equal(requests[0].options.method, 'POST');
  assert.deepEqual(requests[0].options.headers, { Authorization: 'Bearer sk_test_unit', 'Content-Type': 'application/json' });
  assert.ok(requests[0].options.signal instanceof AbortSignal, 'the call has a timeout signal (3 s, below nginx 5 s)');
});

test('a token without a readable sid gives sessionId null (logout then answers 204, C14)', async () => {
  const { identity } = adapter(json(200, { user: { id: 'u', email: 'e@x.test' }, access_token: 'not-a-jwt' }));
  assert.equal((await identity.exchangeCode('c')).sessionId, null);
});

test('4xx -> invalid_code; 5xx, 3xx or a 200 without a user -> unavailable with the status; outcome labels as in Phase 2', async () => {
  for (const [answer, expected, label] of [
    [json(400, { error: 'invalid_grant' }), { ok: false, reason: 'invalid_code' }, '4xx'],
    [json(500, {}), { ok: false, reason: 'unavailable', cause: { status: 500 } }, '5xx'],
    [() => new Response('<html>', { status: 502 }), { ok: false, reason: 'unavailable', cause: { status: 502 } }, '5xx'],
    [json(200, { error: 'fake_failure' }), { ok: false, reason: 'unavailable', cause: { status: 200 } }, '2xx'],
    [json(200, { user: { id: 5, email: 'e@x.test' } }), { ok: false, reason: 'unavailable', cause: { status: 200 } }, '2xx']
  ]) {
    const { identity, recorded } = adapter(answer);
    const { result, written } = await silent(() => identity.exchangeCode('c'));
    const { durationMs, ...rest } = result;
    assert.deepEqual(rest, expected);
    assert.equal(typeof durationMs, 'number');
    assert.deepEqual(recorded.map((r) => r[1]), [label]);
    assert.deepEqual(written, []);
  }
});

test('a call that does not complete -> unavailable with the error, outcome "error"', async () => {
  const { identity, recorded } = adapter(() => {
    throw new TypeError('fetch failed');
  });
  const { result, written } = await silent(() => identity.exchangeCode('c'));
  assert.equal(result.ok, false);
  assert.equal(result.reason, 'unavailable');
  assert.equal(result.cause.error.message, 'fetch failed');
  assert.deepEqual(recorded.map((r) => r[1]), ['error']);
  assert.deepEqual(written, []);
});

test('URLs: the sign-in page with the WorkOS provider names, and the logout page', () => {
  const { identity } = adapter(json(200, {}));
  const own = new URL(identity.authorizationUrl({ provider: undefined, state: 's'.repeat(32), redirectUri: 'http://localhost:3000/api/auth/callback' }));
  assert.equal(own.origin + own.pathname, 'https://api.workos.test/user_management/authorize');
  assert.deepEqual(Object.fromEntries(own.searchParams), {
    response_type: 'code', client_id: 'client_unit', redirect_uri: 'http://localhost:3000/api/auth/callback', provider: 'authkit', state: 's'.repeat(32)
  });
  const google = new URL(identity.authorizationUrl({ provider: 'google', state: 't'.repeat(32), redirectUri: 'r' }));
  assert.equal(google.searchParams.get('provider'), 'GoogleOAuth');
  assert.equal(
    identity.logoutUrl('session_9', 'http://localhost:3000/login.html'),
    'https://api.workos.test/user_management/sessions/logout?session_id=session_9&return_to=http%3A%2F%2Flocalhost%3A3000%2Flogin.html'
  );
});

test('the adapter stays out of the request: no logger, no res.locals, no console in its source', () => {
  const source = fs.readFileSync(path.join(__dirname, '..', '..', 'src', 'infrastructure', 'adapters', 'workos.js'), 'utf8');
  const code = source.replace(/\/\/.*$/gm, '');
  assert.doesNotMatch(code, /res\.locals|\breq\b|\bres\b/, 'no request or response');
  assert.doesNotMatch(code, /console\.|\blog\s*\(|\blog\.error|process\.std(out|err)/, 'no logging');
});
