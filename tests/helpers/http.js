// API_URLS: comma-separated base URLs, one per replica (used for racing writes).
// API_BASE: the single entry point (nginx) used for everything else; defaults to the first replica URL.
//
// Phase 2: every document endpoint needs a session cookie. A client created with api(base) logs in
// lazily: on its first call it signs in a fresh random user through `base` (fake WorkOS) and keeps that
// user's cookie. The shared `client` and `clients` of this module use ONE user per test process (the same
// cookie on the nginx entry point and on each replica path, because sessions live in Postgres).
// Use api(base, { auth: 'none' }) for an anonymous client, api(base, { cookie }) for a fixed cookie,
// and newUser() for a second, independent user.
const crypto = require('node:crypto');

const urls = (process.env.API_URLS || 'http://localhost:3000')
  .split(',')
  .map((u) => u.trim().replace(/\/$/, ''));
const entry = process.env.API_BASE ? process.env.API_BASE.replace(/\/$/, '') : urls[0];

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// One HTTP call. Returns { status, body (parsed JSON or null), headers }. Redirects are not followed.
async function rawCall(base, method, path, { body, rawBody, cookie, headers = {} } = {}) {
  const options = { method, headers: { ...headers }, redirect: 'manual' };
  if (rawBody !== undefined) {
    options.headers['content-type'] = options.headers['content-type'] || 'application/json';
    options.body = rawBody;
  } else if (body !== undefined) {
    options.headers['content-type'] = 'application/json';
    options.body = JSON.stringify(body);
  }
  if (cookie) {
    options.headers.cookie = cookie;
  }
  const res = await fetch(base + path, options);
  const text = await res.text();
  let json = null;
  try {
    json = JSON.parse(text);
  } catch (err) {
    // non-JSON body; leave json as null
  }
  return { status: res.status, body: json, headers: res.headers };
}

// The "sid=..." part of a Set-Cookie header, or null.
function sessionCookie(headers) {
  const setCookie = headers.get('set-cookie');
  const match = setCookie && setCookie.match(/(?:^|,\s*)(sid=[^;]*)/);
  return match ? match[1] : null;
}

function randomEmail() {
  return 'user-' + crypto.randomBytes(6).toString('hex') + '@test.example';
}

// ----- Phase 2e: login through the fake WorkOS (P2-E3) -----
// The test plays the hosted sign-in page: it builds the one-time code the fake WorkOS accepts
// (tests/helpers/fake-workos.js), then calls our callback like the browser would.
// A nonce makes every code unique: the fake WorkOS accepts each code once, like WorkOS.
const fakeCode = (profile) =>
  'user.' + Buffer.from(JSON.stringify({ nonce: crypto.randomBytes(6).toString('hex'), ...profile })).toString('base64url');

// The value of cookie `name` in the Set-Cookie headers, as "name=value", or null.
function setCookieValue(headers, name) {
  for (const line of headers.getSetCookie ? headers.getSetCookie() : []) {
    const pair = line.split(';')[0];
    if (pair.startsWith(name + '=')) {
      return pair;
    }
  }
  return null;
}

async function retry429(call) {
  for (let attempt = 0; attempt < 40; attempt++) {
    const res = await call();
    if (res.status !== 429) {
      return res;
    }
    await sleep(250 + Math.random() * 250);
  }
  throw new Error('still rate limited after 40 attempts');
}

// C12: GET /api/auth/login. Returns the response, the state cookie ("wos_state=...") and the
// parameters of the WorkOS authorize URL the app redirected to.
async function startLogin(base, query = '') {
  const res = await retry429(() => rawCall(base, 'GET', '/api/auth/login' + query));
  const location = res.headers.get('location') || '';
  const params = location ? Object.fromEntries(new URL(location).searchParams) : {};
  return { res, location, params, stateCookie: setCookieValue(res.headers, 'wos_state') };
}

// C13: GET /api/auth/callback with a code and state, carrying the state cookie.
function callback(base, { code, state, stateCookie, cookie }) {
  const query = new URLSearchParams();
  if (code !== undefined) query.set('code', code);
  if (state !== undefined) query.set('state', state);
  const cookies = [stateCookie, cookie].filter(Boolean).join('; ');
  return retry429(() => rawCall(base, 'GET', '/api/auth/callback?' + query, { cookie: cookies || undefined }));
}

// A full WorkOS login of `profile` ({ email, email_verified?, id? }). Returns the callback response and
// the session cookie ("sid=...") or null.
async function workosLogin(base, profile, query = '') {
  const start = await startLogin(base, query);
  if (start.res.status !== 302) {
    throw new Error('login redirect failed: ' + start.res.status);
  }
  const res = await callback(base, { code: fakeCode(profile), state: start.params.state, stateCookie: start.stateCookie });
  return { res, cookie: setCookieValue(res.headers, 'sid'), start };
}

// A new session for an existing user (a second login through WorkOS).
async function login(base, user) {
  const { res, cookie } = await workosLogin(base, { email: user.email });
  if (!cookie) throw new Error('login failed: ' + res.status + ' ' + res.headers.get('location'));
  return cookie;
}

// Creates a new user through `base` and returns { id, email, cookie }: the first WorkOS login creates the
// account (C13). The nginx rate limit on auth endpoints can answer 429 when many test processes log in at
// once; that is retried with a short backoff (retry429).
async function register(base, email = randomEmail()) {
  const { res, cookie } = await workosLogin(base, { email });
  if (!cookie) {
    throw new Error('WorkOS login failed: ' + res.status + ' ' + res.headers.get('location'));
  }
  const me = await rawCall(base, 'GET', '/api/auth/me', { cookie });
  return { id: me.body.id, email, cookie };
}

const sessions = new Map(); // session key -> Promise<cookie>

// options.auth: 'auto' (default) or 'none'; options.cookie: a fixed cookie string;
// options.sessionKey / options.registerBase: share one lazily registered user between clients.
function api(base, options = {}) {
  const key = options.sessionKey || base;
  const registerBase = options.registerBase || base;
  async function cookie() {
    if (options.cookie !== undefined) {
      return options.cookie;
    }
    if (options.auth === 'none') {
      return null;
    }
    if (!sessions.has(key)) {
      sessions.set(key, register(registerBase).then((u) => u.cookie));
    }
    return sessions.get(key);
  }
  const call = async (method, path, body, rawBody) =>
    rawCall(base, method, path, { body, rawBody, cookie: await cookie() });
  return {
    base,
    cookie,
    get: (path) => call('GET', path),
    post: (path, body) => call('POST', path, body),
    put: (path, body) => call('PUT', path, body),
    del: (path) => call('DELETE', path),
    raw: (method, path, opts = {}) => rawCall(base, method, path, opts)
  };
}

const shared = { sessionKey: 'default', registerBase: entry };
const clients = urls.map((u) => api(u, shared));
const client = api(entry, shared);

// A fresh, independent user: a client on the entry point and one per replica path, all with its cookie.
async function newUser(base = entry) {
  const user = await register(base);
  return {
    ...user,
    client: api(base, { cookie: user.cookie }),
    clients: urls.map((u) => api(u, { cookie: user.cookie }))
  };
}

module.exports = {
  clients, client, api, newUser, register, login, rawCall, sessionCookie, randomEmail, entry,
  fakeCode, setCookieValue, startLogin, callback, workosLogin, retry429
};
