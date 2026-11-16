// Fake WorkOS for the test stacks (P2-E3). Implements only the WorkOS calls CollabDocs makes:
//   GET  /user_management/authorize        (the browser would be sent to the hosted page)
//   POST /user_management/authenticate     (code exchange, grant_type=authorization_code)
//   GET  /user_management/sessions/logout  (the browser would end the WorkOS session here)
// plus GET /healthz for Compose.
//
// The hosted sign-in page is simulated by the TEST, which builds the one-time code itself:
//   code = "user." + base64url(JSON { email, email_verified?, id? })   -> that user signs in
//   code = "fail." + <HTTP status>                                    -> the exchange answers that status
//   code = "slow." + <milliseconds>                                   -> the exchange answers after a delay
// The WorkOS user id is derived from the email unless given, so repeated logins of one email are one
// WorkOS user. Every code works once (a second exchange gets 400 invalid_grant, as WorkOS does).
// The access token is a JWT-shaped string whose payload carries the WorkOS session id ("sid").
// Requests must carry the expected client id and API key (FAKE_CLIENT_ID, FAKE_API_KEY).
// Not a WorkOS implementation: it exists so AC tests run from a clean checkout without secrets.
const http = require('node:http');
const crypto = require('node:crypto');

const port = Number(process.env.PORT || 4000);
const apiKey = process.env.FAKE_API_KEY || 'sk_test_fake';
const clientId = process.env.FAKE_CLIENT_ID || 'client_fake';
const used = new Set();

const b64url = (value) => Buffer.from(value).toString('base64url');

function send(res, status, body) {
  res.writeHead(status, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(body));
}

function readBody(req) {
  return new Promise((resolve) => {
    let data = '';
    req.on('data', (chunk) => {
      data += chunk;
    });
    req.on('end', () => {
      try {
        resolve(JSON.parse(data));
      } catch (err) {
        resolve(null);
      }
    });
  });
}

async function authenticate(req, res) {
  const body = await readBody(req);
  if (!body || body.client_id !== clientId || body.client_secret !== apiKey || req.headers.authorization !== 'Bearer ' + apiKey) {
    return send(res, 401, { error: 'invalid_client' });
  }
  if (body.grant_type !== 'authorization_code' || typeof body.code !== 'string') {
    return send(res, 400, { error: 'invalid_request' });
  }
  const [kind, value] = body.code.split('.');
  if (kind === 'fail') {
    return send(res, Number(value) || 500, { error: 'fake_failure' });
  }
  if (kind === 'slow') {
    await new Promise((resolve) => setTimeout(resolve, Number(value) || 0));
  }
  if (used.has(body.code)) {
    return send(res, 400, { error: 'invalid_grant', error_description: 'The code has expired or is invalid.' });
  }
  let profile;
  try {
    profile = kind === 'slow' ? { email: 'slow-' + crypto.randomBytes(4).toString('hex') + '@test.example' } : JSON.parse(Buffer.from(value, 'base64url').toString('utf8'));
  } catch (err) {
    profile = null;
  }
  if ((kind !== 'user' && kind !== 'slow') || !profile || typeof profile.email !== 'string') {
    return send(res, 400, { error: 'invalid_grant', error_description: 'The code has expired or is invalid.' });
  }
  used.add(body.code);
  const id = profile.id || 'user_fake_' + crypto.createHash('sha256').update(profile.email.toLowerCase()).digest('hex').slice(0, 24);
  const sid = 'session_fake_' + crypto.randomBytes(8).toString('hex');
  const accessToken = [b64url(JSON.stringify({ alg: 'none' })), b64url(JSON.stringify({ sid, sub: id })), 'fake'].join('.');
  send(res, 200, {
    user: {
      object: 'user',
      id,
      email: profile.email,
      email_verified: profile.email_verified !== false,
      first_name: null,
      last_name: null
    },
    organization_id: null,
    access_token: accessToken,
    refresh_token: 'refresh_fake_' + crypto.randomBytes(8).toString('hex'),
    authentication_method: 'Password'
  });
}

const server = http.createServer((req, res) => {
  const url = new URL(req.url, 'http://fake-workos');
  if (req.method === 'GET' && url.pathname === '/healthz') {
    return send(res, 200, { status: 'ok' });
  }
  if (req.method === 'GET' && url.pathname === '/user_management/authorize') {
    // A real browser would see the hosted page; tests read the parameters from the app's redirect.
    return send(res, 200, { page: 'fake hosted sign-in', params: Object.fromEntries(url.searchParams) });
  }
  if (req.method === 'POST' && url.pathname === '/user_management/authenticate') {
    return authenticate(req, res);
  }
  if (req.method === 'GET' && url.pathname === '/user_management/sessions/logout') {
    res.writeHead(302, { Location: url.searchParams.get('return_to') || '/' });
    return res.end();
  }
  send(res, 404, { error: 'not_found' });
});

server.listen(port, () => console.log(JSON.stringify({ msg: 'fake WorkOS listening', port })));
process.on('SIGTERM', () => server.close(() => process.exit(0)));
